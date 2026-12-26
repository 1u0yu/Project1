//! 便签、图片、导入导出的存储逻辑。
//!
//! 数据目录结构：
//! ```text
//! <data_dir>/
//! ├── notes/<note-id>.json   每条便签一个文件
//! └── assets/<note-id>/      该便签的图片（uuid 命名）
//! ```
//!
//! 本模块不依赖 Tauri（只用到 tauri::AppError 同构的错误类型），可用 `cargo test` 直接测试。

use crate::atomic::write_bytes_atomic;
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use uuid::Uuid;

pub const NOTES_DIR: &str = "notes";
pub const ASSETS_DIR: &str = "assets";
pub const TRASH_DIR: &str = "trash";
pub const CORRUPT_DIR: &str = "corrupt";
const PREVIEW_LIMIT: usize = 120;

/// 便签写操作的全局串行锁：把「读-改-写」整段串行化，避免多个窗口同时保存时后写覆盖先写。
static WRITE_GUARD: Mutex<()> = Mutex::new(());

/// 取得便签写操作的全局锁（锁中毒时恢复，而不是让后续所有保存都失败）。
pub(crate) fn lock_writes() -> MutexGuard<'static, ()> {
    WRITE_GUARD
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 迁移时不应带到新目录的条目：设置文件、回收站、损坏隔离区，以及迁移自身的临时目录。
fn is_internal_entry(name: &str) -> bool {
    name == crate::settings::SETTINGS_FILE
        || name == TRASH_DIR
        || name == CORRUPT_DIR
        || name == crate::backup::BACKUP_DIR
        || name.starts_with(".sujian-migration-")
        || name.starts_with(".sujian-backup-")
        || name.starts_with(".sujian-restore-")
}

/// 把数据目录从 `from` 迁移到 `to`（notes、assets、board、groups 等），并尽量做到中断安全：
/// 1. 先把源目录内容完整复制到目标目录下的临时 staging 目录（跳过 settings.json / trash / corrupt）；
/// 2. 再把目标目录已有的同名条目改名移入备份目录，然后用 rename 把 staging 条目逐个就位；
/// 3. 任一步失败则把已就位的条目移走、把备份条目还原，最后清理 staging，不留下半迁移状态；
/// 4. 全部成功后删除 staging 与备份。
pub fn migrate_data_dir(from: &Path, to: &Path) -> Result<(), AppError> {
    if from == to {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    // 目标目录落在源目录内部时会无限递归复制，直接拒绝
    let from_canon = fs::canonicalize(from).unwrap_or_else(|_| from.to_path_buf());
    let to_canon = fs::canonicalize(to).unwrap_or_else(|_| to.to_path_buf());
    if to_canon != from_canon && to_canon.starts_with(&from_canon) {
        return Err(AppError::new("dataDir", "新目录不能位于当前数据目录之内"));
    }
    let Ok(entries) = fs::read_dir(from) else {
        return Ok(());
    };
    let token = Uuid::new_v4().simple().to_string();
    let staging = to.join(format!(".sujian-migration-{token}"));
    let backup = to.join(format!(".sujian-backup-{token}"));

    // 第 1 步：完整复制到 staging。失败时目标目录不受任何影响。
    let staged: Vec<String> = (|| -> Result<Vec<String>, AppError> {
        fs::create_dir_all(&staging)?;
        let mut names = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name();
            if is_internal_entry(&name.to_string_lossy()) {
                continue;
            }
            let src = entry.path();
            let dst = staging.join(&name);
            let file_type = entry.file_type()?;
            if file_type.is_dir() {
                copy_dir_recursive(&src, &dst)?;
            } else if file_type.is_file() {
                fs::copy(&src, &dst)?;
            } else {
                continue;
            }
            names.push(name.to_string_lossy().into_owned());
        }
        Ok(names)
    })()
    .inspect_err(|_| {
        let _ = fs::remove_dir_all(&staging);
    })?;

    if staged.is_empty() {
        let _ = fs::remove_dir_all(&staging);
        return Ok(());
    }

    // 第 2 步：把 staging 逐项合并进目标目录。同名文件先移入备份再替换；
    // 两侧都是目录时递归合并，目标目录里独有的文件原地保留，不随整目录替换丢失。
    fs::create_dir_all(&backup)?;
    let mut placed: Vec<PathBuf> = Vec::new();
    let mut backed_up: Vec<PathBuf> = Vec::new();
    let mut failure: Option<AppError> = None;
    for name in &staged {
        if let Err(err) = merge_stage_into_target(
            &staging,
            to,
            &backup,
            Path::new(name),
            &mut placed,
            &mut backed_up,
        ) {
            failure = Some(err);
            break;
        }
    }

    if let Some(err) = failure {
        // 回滚：先撤下已就位的条目，再还原备份；尽力而为，最后把原始错误返回。
        for rel in placed.iter().rev() {
            let dst = to.join(rel);
            if dst.is_dir() {
                let _ = fs::remove_dir_all(&dst);
            } else {
                let _ = fs::remove_file(&dst);
            }
        }
        for rel in backed_up.iter().rev() {
            let dst = to.join(rel);
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::rename(backup.join(rel), dst);
        }
        let _ = fs::remove_dir_all(&staging);
        let _ = fs::remove_dir_all(&backup);
        return Err(err);
    }

    // 第 3 步：成功，清理 staging 与备份。
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_dir_all(&backup);
    Ok(())
}

/// 把 `staging/<rel>` 合并进 `target/<rel>`：
/// - 两侧都是目录：逐个子项递归合并（目标独有的文件保留）；
/// - 否则若目标已有同名条目：先改名移入 `backup/<rel>`，再把 staging 条目 rename 就位；
/// - 已就位与已备份的相对路径分别记入 `placed` / `backed_up`，失败时供上层逆序回滚。
fn merge_stage_into_target(
    staging: &Path,
    target: &Path,
    backup: &Path,
    rel: &Path,
    placed: &mut Vec<PathBuf>,
    backed_up: &mut Vec<PathBuf>,
) -> Result<(), AppError> {
    let staged_path = staging.join(rel);
    let dst = target.join(rel);
    let staged_is_dir = fs::metadata(&staged_path)?.is_dir();
    if staged_is_dir && dst.is_dir() {
        let mut children: Vec<std::ffi::OsString> = Vec::new();
        for entry in fs::read_dir(&staged_path)?.flatten() {
            children.push(entry.file_name());
        }
        for child in children {
            merge_stage_into_target(staging, target, backup, &rel.join(child), placed, backed_up)?;
        }
        return Ok(());
    }
    if dst.exists() {
        let backup_path = backup.join(rel);
        if let Some(parent) = backup_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::rename(&dst, &backup_path)?;
        backed_up.push(rel.to_path_buf());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(&staged_path, &dst)?;
    placed.push(rel.to_path_buf());
    Ok(())
}

fn copy_dir_recursive(from: &Path, to: &Path) -> Result<(), AppError> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)?.flatten() {
        let src = entry.path();
        let dst = to.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            copy_dir_recursive(&src, &dst)?;
        } else if file_type.is_file() {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// 列表接口返回的便签元数据（不含正文）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    pub id: String,
    pub title: String,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub preview: String,
    pub word_count: usize,
    /// 所属分组 id；None / 缺省表示未分组（旧数据向后兼容）
    #[serde(default)]
    pub group_id: Option<String>,
}

/// 完整便签。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub created_at: i64,
    /// 毫秒时间戳
    pub updated_at: i64,
    /// 所属分组 id（见 groups.rs）；旧便签文件没有此字段时按未分组处理
    #[serde(default)]
    pub group_id: Option<String>,
}

impl Note {
    fn new() -> Self {
        let now = now_ms();
        Self {
            id: Uuid::new_v4().to_string(),
            title: String::new(),
            content: String::new(),
            tags: Vec::new(),
            pinned: false,
            created_at: now,
            updated_at: now,
            group_id: None,
        }
    }

    fn meta(&self) -> NoteMeta {
        NoteMeta {
            id: self.id.clone(),
            title: self.title.clone(),
            tags: self.tags.clone(),
            pinned: self.pinned,
            created_at: self.created_at,
            updated_at: self.updated_at,
            preview: make_preview(&self.content),
            word_count: count_words(&self.content),
            group_id: self.group_id.clone(),
        }
    }
}

/// 保存时的局部更新：字段为 None 表示保持不变。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePatch {
    pub title: Option<String>,
    pub content: Option<String>,
    pub tags: Option<Vec<String>>,
    pub pinned: Option<bool>,
}

/// 回收站条目（列表展示用）。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub trash_id: String,
    pub note_id: String,
    pub title: String,
    pub preview: String,
    pub deleted_at: i64,
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 生成列表摘要：去掉 Markdown 图片/链接语法与常见标记，压缩空白后截断。
pub fn make_preview(content: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut total = 0usize;
    for line in content.lines() {
        let stripped = strip_inline_markdown(line.trim());
        let stripped = stripped.trim();
        if stripped.is_empty() {
            continue;
        }
        total += stripped.chars().count() + 1;
        parts.push(stripped.to_string());
        if total >= PREVIEW_LIMIT {
            break;
        }
    }
    let collapsed = parts.join(" ");
    let collapsed = collapsed.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > PREVIEW_LIMIT {
        let cut: String = collapsed.chars().take(PREVIEW_LIMIT).collect();
        format!("{}…", cut.trim_end())
    } else {
        collapsed
    }
}

/// 去掉行首的标题/引用/列表标记，以及行内的图片、链接、强调语法。
fn strip_inline_markdown(line: &str) -> String {
    let mut text = line
        .trim_start_matches(['#', '>', '-', '*', '+', ' '])
        .trim();
    // 有序列表前缀 "1. "
    let digits: String = text.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty() {
        let rest = &text[digits.len()..];
        if let Some(after) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            text = after.trim();
        }
    }

    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        // 图片 ![alt](src) 整段丢弃；链接 [text](url) 只保留 text
        let is_image = chars[i] == '!' && i + 1 < chars.len() && chars[i + 1] == '[';
        if is_image || chars[i] == '[' {
            let open = if is_image { i + 1 } else { i };
            if let Some((text_part, next)) = parse_inline_link(&chars, open) {
                if !is_image {
                    out.push_str(&text_part);
                }
                i = next;
                continue;
            }
        }
        if chars[i] == '`' || chars[i] == '*' || (chars[i] == '_' && is_marker_edge(&chars, i)) {
            i += 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// `chars[open]` 为 `[`，解析 `[text](url)` 结构，返回 (text, 结束位置之后的下标)。
fn parse_inline_link(chars: &[char], open: usize) -> Option<(String, usize)> {
    let mut depth = 0usize;
    let mut close_bracket = None;
    for (idx, c) in chars.iter().enumerate().skip(open) {
        match c {
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    close_bracket = Some(idx);
                    break;
                }
            }
            _ => {}
        }
    }
    let close_bracket = close_bracket?;
    if chars.get(close_bracket + 1) != Some(&'(') {
        return None;
    }
    let mut paren = 0usize;
    let mut close_paren = None;
    for (idx, c) in chars.iter().enumerate().skip(close_bracket + 1) {
        match c {
            '(' => paren += 1,
            ')' => {
                paren -= 1;
                if paren == 0 {
                    close_paren = Some(idx);
                    break;
                }
            }
            _ => {}
        }
    }
    let close_paren = close_paren?;
    let text_part: String = chars[open + 1..close_bracket].iter().collect();
    Some((text_part, close_paren + 1))
}

/// 下划线只在单词边界处当作强调标记，避免拆掉 snake_case 这类标识符。
fn is_marker_edge(chars: &[char], i: usize) -> bool {
    let prev_word = i > 0 && chars[i - 1].is_alphanumeric();
    let next_word = i + 1 < chars.len() && chars[i + 1].is_alphanumeric();
    !(prev_word && next_word)
}

/// 字数统计：中日韩字符逐字计数，拉丁文按空白分词计数。
pub fn count_words(content: &str) -> usize {
    let mut count = 0;
    let mut in_word = false;
    for c in content.chars() {
        if c.is_whitespace() {
            in_word = false;
        } else if is_cjk(c) {
            count += 1;
            in_word = false;
        } else if !in_word {
            count += 1;
            in_word = true;
        }
    }
    count
}

fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x3000..=0x303F | 0x3040..=0x30FF |
        0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF)
}

#[derive(Debug, Clone)]
pub struct NoteStore {
    data_dir: PathBuf,
}

impl NoteStore {
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        Self {
            data_dir: data_dir.into(),
        }
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn notes_dir(&self) -> PathBuf {
        self.data_dir.join(NOTES_DIR)
    }

    pub fn assets_dir(&self) -> PathBuf {
        self.data_dir.join(ASSETS_DIR)
    }

    pub fn note_assets_dir(&self, id: &str) -> PathBuf {
        self.assets_dir().join(safe_id(id))
    }

    fn note_path(&self, id: &str) -> PathBuf {
        self.notes_dir().join(format!("{}.json", safe_id(id)))
    }

    /// 列表：只读元数据，按置顶优先、最近更新在前排序。
    pub fn list(&self) -> Result<Vec<NoteMeta>, AppError> {
        let dir = self.notes_dir();
        let mut metas = Vec::new();
        let Ok(entries) = fs::read_dir(&dir) else {
            return Ok(metas);
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            match read_note_file(&path) {
                Some(note) => metas.push(note.meta()),
                None => continue, // 损坏文件跳过，不阻塞其余便签
            }
        }
        metas.sort_by(|a, b| {
            b.pinned
                .cmp(&a.pinned)
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        Ok(metas)
    }

    pub fn get(&self, id: &str) -> Result<Note, AppError> {
        read_note_file(&self.note_path(id)).ok_or_else(|| AppError::not_found(id))
    }

    /// 全文搜索（标题、标签、正文，忽略大小写），只返回命中的便签 id。
    pub fn search(&self, query: &str) -> Result<Vec<String>, AppError> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let Ok(entries) = fs::read_dir(self.notes_dir()) else {
            return Ok(Vec::new());
        };
        let mut ids = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Some(note) = read_note_file(&path) else {
                continue;
            };
            let hit = note.title.to_lowercase().contains(&needle)
                || note.content.to_lowercase().contains(&needle)
                || note
                    .tags
                    .iter()
                    .any(|tag| tag.to_lowercase().contains(&needle));
            if hit {
                ids.push(note.id);
            }
        }
        Ok(ids)
    }

    pub fn create(&self) -> Result<Note, AppError> {
        self.create_in_group(None)
    }

    /// 在指定分组下新建空白便签；`group_id` 为 None 表示未分组。
    pub fn create_in_group(&self, group_id: Option<&str>) -> Result<Note, AppError> {
        let _guard = lock_writes();
        fs::create_dir_all(self.notes_dir())?;
        let mut note = Note::new();
        note.group_id = group_id.map(str::to_string);
        write_note_file(&self.note_path(&note.id), &note)?;
        Ok(note)
    }

    /// 修改单条便签的所属分组；`group_id` 为 None 表示移出分组（未分组）。
    pub fn set_note_group(&self, id: &str, group_id: Option<&str>) -> Result<NoteMeta, AppError> {
        let _guard = lock_writes();
        let mut note = self.get(id)?;
        note.group_id = group_id.map(str::to_string);
        write_note_file(&self.note_path(id), &note)?;
        Ok(note.meta())
    }

    /// 把一组便签改挂到指定分组（None 表示移出分组）。删除分组时调用。
    pub fn set_group_for_notes(
        &self,
        ids: &[String],
        group_id: Option<&str>,
    ) -> Result<(), AppError> {
        let _guard = lock_writes();
        for id in ids {
            let Ok(mut note) = self.get(id) else {
                continue;
            };
            if note.group_id.as_deref() == group_id {
                continue;
            }
            note.group_id = group_id.map(str::to_string);
            write_note_file(&self.note_path(id), &note)?;
        }
        Ok(())
    }

    pub fn save(&self, id: &str, patch: NotePatch) -> Result<NoteMeta, AppError> {
        self.save_if_unchanged(id, patch, None)
    }

    /// 带乐观并发校验的保存：`expected_updated_at` 与磁盘上的 `updatedAt` 不一致时拒绝写入，
    /// 避免一个窗口用旧草稿静默覆盖另一个窗口刚保存的内容（返回 code = "conflict"）。
    /// `updatedAt` 保证严格递增（即使两次保存落在同一毫秒）。
    pub fn save_if_unchanged(
        &self,
        id: &str,
        patch: NotePatch,
        expected_updated_at: Option<i64>,
    ) -> Result<NoteMeta, AppError> {
        let _guard = lock_writes();
        let mut note = self.get(id)?;
        if let Some(expected) = expected_updated_at {
            if note.updated_at != expected {
                return Err(AppError::new(
                    "conflict",
                    "该便签已在其他窗口被修改，本次保存已取消；你当前窗口里的内容仍然保留，请先复制修改再重新打开该便签。",
                ));
            }
        }
        if let Some(title) = patch.title {
            note.title = title;
        }
        if let Some(content) = patch.content {
            note.content = content;
        }
        if let Some(tags) = patch.tags {
            note.tags = normalize_tags(tags);
        }
        if let Some(pinned) = patch.pinned {
            note.pinned = pinned;
        }

        note.updated_at = now_ms().max(note.updated_at + 1);
        write_note_file(&self.note_path(id), &note)?;
        Ok(note.meta())
    }

    /// 把 `source_id` 合并进 `target_id`：source 正文追加到 target 末尾（带来源标题），
    /// 标签取并集，source 引用的图片复制到 target 的 assets 目录并重写链接，最后删除 source。
    /// 返回更新后的 target 元数据。
    pub fn merge_notes(&self, source_id: &str, target_id: &str) -> Result<NoteMeta, AppError> {
        let _guard = lock_writes();
        if source_id == target_id {
            return Err(AppError::new("merge", "不能把便签合并到它自己"));
        }
        let source = self.get(source_id)?;
        let mut target = self.get(target_id)?;

        let source_prefix = format!("{}/{}/", ASSETS_DIR, safe_id(source_id));
        let rewritten =
            self.copy_source_assets(source_id, target_id, &source.content, &source_prefix)?;

        // 合并标签（去重）
        for tag in source.tags {
            if !target.tags.iter().any(|existing| existing == &tag) {
                target.tags.push(tag);
            }
        }
        target.tags = normalize_tags(target.tags);

        let heading = if source.title.trim().is_empty() {
            "## 合并的便签".to_string()
        } else {
            format!("## {}", source.title.trim())
        };
        let merged_part = format!("{heading}\n\n{}", rewritten.trim_end());
        if target.content.trim().is_empty() {
            target.content = merged_part;
        } else {
            target.content = format!("{}\n\n---\n\n{merged_part}", target.content.trim_end());
        }
        target.updated_at = now_ms().max(target.updated_at + 1);
        write_note_file(&self.note_path(target_id), &target)?;
        // 合并是「把 source 的内容并入 target」，source 不进入回收站，避免产生重复内容。
        self.delete_locked(source_id, false)?;
        Ok(target.meta())
    }

    /// 把 source 的图片复制进 target 的 assets 目录，并把正文里指向 source 图片的相对路径改写为 target 的路径。
    fn copy_source_assets(
        &self,
        source_id: &str,
        target_id: &str,
        content: &str,
        source_prefix: &str,
    ) -> Result<String, AppError> {
        let source_dir = self.note_assets_dir(source_id);
        if !source_prefix.is_empty() && content.contains(source_prefix) && source_dir.exists() {
            let target_dir = self.note_assets_dir(target_id);
            fs::create_dir_all(&target_dir)?;
            let mut out = String::with_capacity(content.len());
            let mut rest = content;
            while let Some(idx) = rest.find(source_prefix) {
                out.push_str(&rest[..idx]);
                rest = &rest[idx + source_prefix.len()..];
                // 取到路径结束（空白、括号、引号为止）
                let end = rest
                    .find(|c: char| c.is_whitespace() || matches!(c, ')' | '"' | '\'' | '>' | ']'))
                    .unwrap_or(rest.len());
                let file_name = &rest[..end];
                let source_file = source_dir.join(file_name);
                if !file_name.is_empty()
                    && !file_name.contains('/')
                    && !file_name.contains('\\')
                    && source_file.exists()
                {
                    let dest_name = format!("{}-{}", Uuid::new_v4().simple(), file_name);
                    fs::copy(&source_file, target_dir.join(&dest_name))?;
                    out.push_str(&format!("{ASSETS_DIR}/{}/{dest_name}", safe_id(target_id)));
                } else {
                    // 找不到文件时保留原路径，避免静默丢图
                    out.push_str(source_prefix);
                    out.push_str(file_name);
                }
                rest = &rest[end..];
            }
            out.push_str(rest);
            Ok(out)
        } else {
            Ok(content.to_string())
        }
    }

    pub fn delete(&self, id: &str) -> Result<(), AppError> {
        let _guard = lock_writes();
        self.delete_locked(id, true)
    }

    /// 删除便签。`to_trash = true` 时把便签 JSON 与图片目录整体移入 `trash/<时间戳>-<短id>/`，
    /// 可在回收站里恢复；`false` 表示物理删除（用于合并后移除 source）。
    fn delete_locked(&self, id: &str, to_trash: bool) -> Result<(), AppError> {
        let path = self.note_path(id);
        if !path.exists() {
            return Err(AppError::not_found(id));
        }
        if to_trash {
            return self.move_to_trash(id, &path);
        }
        fs::remove_file(path)?;
        let assets = self.note_assets_dir(id);
        if assets.exists() {
            fs::remove_dir_all(assets)?;
        }
        Ok(())
    }

    fn trash_dir(&self) -> PathBuf {
        self.data_dir.join(TRASH_DIR)
    }

    fn move_to_trash(&self, id: &str, note_path: &Path) -> Result<(), AppError> {
        let trash = self.trash_dir();
        fs::create_dir_all(&trash)?;
        let token = Uuid::new_v4().simple().to_string();
        let entry = trash.join(format!("{}-{}", now_ms(), &token[..8]));
        fs::create_dir_all(&entry)?;
        if let Err(err) = fs::rename(note_path, entry.join("note.json")) {
            let _ = fs::remove_dir_all(&entry);
            return Err(err.into());
        }
        let assets = self.note_assets_dir(id);
        if assets.exists() {
            if let Err(err) = fs::rename(&assets, entry.join("assets")) {
                // 图片移入失败：把便签文件放回原位，避免便签与图片被拆到两处。
                let _ = fs::rename(entry.join("note.json"), note_path);
                let _ = fs::remove_dir_all(&entry);
                return Err(err.into());
            }
        }
        Ok(())
    }

    /// 回收站条目（按删除时间倒序）。
    pub fn trash_list(&self) -> Result<Vec<TrashItem>, AppError> {
        let dir = self.trash_dir();
        let Ok(entries) = fs::read_dir(&dir) else {
            return Ok(Vec::new());
        };
        let mut items = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(note) = read_note_file(&path.join("note.json")) else {
                continue;
            };
            let trash_id = entry.file_name().to_string_lossy().to_string();
            let deleted_at = trash_id
                .split('-')
                .next()
                .and_then(|part| part.parse::<i64>().ok())
                .unwrap_or(0);
            items.push(TrashItem {
                trash_id,
                note_id: note.id.clone(),
                title: note.title.clone(),
                preview: make_preview(&note.content),
                deleted_at,
            });
        }
        items.sort_by_key(|a| std::cmp::Reverse(a.deleted_at));
        Ok(items)
    }

    /// 从回收站恢复一条便签（保留原 id 与图片）；同名便签仍然存在时拒绝恢复，避免覆盖。
    pub fn trash_restore(&self, trash_id: &str) -> Result<NoteMeta, AppError> {
        let _guard = lock_writes();
        let valid = !trash_id.is_empty()
            && trash_id.len() <= 128
            && trash_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !valid {
            return Err(AppError::new("trash", "无效的回收站条目"));
        }
        let entry = self.trash_dir().join(trash_id);
        let note_path = entry.join("note.json");
        let note = read_note_file(&note_path)
            .ok_or_else(|| AppError::new("trash", "回收站条目不存在或已损坏"))?;
        let target = self.note_path(&note.id);
        if target.exists() {
            return Err(AppError::new(
                "trash",
                "同名便签仍然存在，无法恢复；请先删除或重命名当前便签。",
            ));
        }
        let assets_src = entry.join("assets");
        let assets_dst = self.note_assets_dir(&note.id);
        if assets_src.exists() && assets_dst.exists() {
            return Err(AppError::new(
                "trash",
                "该便签的同名图片目录仍然存在，无法恢复。",
            ));
        }
        fs::create_dir_all(self.notes_dir())?;
        fs::rename(&note_path, &target)?;
        if assets_src.exists() {
            if let Err(err) = (|| -> std::io::Result<()> {
                fs::create_dir_all(self.assets_dir())?;
                fs::rename(&assets_src, &assets_dst)
            })() {
                let _ = fs::rename(&target, &note_path);
                return Err(err.into());
            }
        }
        let _ = fs::remove_dir(&entry);
        Ok(note.meta())
    }

    /// 清空回收站（物理删除）。
    pub fn trash_empty(&self) -> Result<(), AppError> {
        let _guard = lock_writes();
        let dir = self.trash_dir();
        if dir.exists() {
            fs::remove_dir_all(dir)?;
        }
        Ok(())
    }

    /// 扫描 notes 目录：把无法解析的 JSON 文件移入 `corrupt/<时间戳>-<原文件名>` 隔离，
    /// 返回被隔离的文件名。只处理「内容存在但解析失败」的文件，读取失败（如临时占用）不动它。
    pub fn quarantine_corrupt(&self) -> Vec<String> {
        let _guard = lock_writes();
        let dir = self.notes_dir();
        let Ok(entries) = fs::read_dir(&dir) else {
            return Vec::new();
        };
        let corrupt = self.data_dir.join(CORRUPT_DIR);
        let mut names = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = fs::read_to_string(&path) else {
                continue;
            };
            if serde_json::from_str::<Note>(&text).is_ok() {
                continue;
            }
            if fs::create_dir_all(&corrupt).is_err() {
                continue;
            }
            let file_name = entry.file_name().to_string_lossy().to_string();
            let target = corrupt.join(format!("{}-{}", now_ms(), file_name));
            if fs::rename(&path, &target).is_ok() {
                names.push(file_name);
            }
        }
        names
    }

    /// 保存图片字节到 `assets/<note-id>/<uuid>.<ext>`，返回 Markdown 可用的相对路径。
    pub fn save_image_bytes(
        &self,
        note_id: &str,
        bytes: &[u8],
        ext: &str,
    ) -> Result<String, AppError> {
        let _guard = lock_writes();
        self.save_image_bytes_locked(note_id, bytes, ext)
    }

    fn save_image_bytes_locked(
        &self,
        note_id: &str,
        bytes: &[u8],
        ext: &str,
    ) -> Result<String, AppError> {
        let ext =
            normalize_image_ext(ext).ok_or_else(|| AppError::new("image", "不支持的图片格式"))?;
        if bytes.is_empty() {
            return Err(AppError::new("image", "图片内容为空"));
        }
        let dir = self.note_assets_dir(note_id);
        fs::create_dir_all(&dir)?;
        // 先确认便签存在（不存在的 id 不允许写图片）
        if !self.note_path(note_id).exists() {
            return Err(AppError::not_found(note_id));
        }
        let file_name = format!("{}.{}", Uuid::new_v4(), ext);
        write_bytes_atomic(&dir.join(&file_name), bytes)?;
        Ok(format!("{}/{}/{}", ASSETS_DIR, safe_id(note_id), file_name))
    }

    /// 从本地路径拷贝图片（拖入文件、本地选图、导入 Markdown 时使用）。
    pub fn import_image(&self, note_id: &str, source: &Path) -> Result<String, AppError> {
        let _guard = lock_writes();
        self.import_image_locked(note_id, source)
    }

    fn import_image_locked(&self, note_id: &str, source: &Path) -> Result<String, AppError> {
        if !self.note_path(note_id).exists() {
            return Err(AppError::not_found(note_id));
        }
        let ext = source
            .extension()
            .and_then(|e| e.to_str())
            .and_then(normalize_image_ext)
            .ok_or_else(|| AppError::new("image", "不支持的图片格式"))?;
        let bytes = fs::read(source)?;
        self.save_image_bytes_locked(note_id, &bytes, &ext)
    }

    /// 导入 `.md` 文件为一条新便签：正文原样保存；若同目录存在相对路径引用的图片，
    /// 一并拷贝到该便签的 assets 目录并重写链接。
    pub fn import_markdown(&self, source: &Path) -> Result<Note, AppError> {
        let _guard = lock_writes();
        let text = fs::read_to_string(source)
            .map_err(|e| AppError::new("io", format!("无法读取文件：{e}")))?;
        fs::create_dir_all(self.notes_dir())?;

        // 标题优先取文件名，若正文第一个标题存在也可保留在正文里
        let title = source
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("导入的便签")
            .to_string();

        let mut note = Note::new();
        note.title = title;
        // 先落盘再处理图片：import_image 会校验便签是否存在
        write_note_file(&self.note_path(&note.id), &note)?;
        let base_dir = source.parent().unwrap_or_else(|| Path::new("."));
        note.content = self.rewrite_imported_images(&note.id, &text, base_dir)?;
        write_note_file(&self.note_path(&note.id), &note)?;
        Ok(note)
    }

    fn rewrite_imported_images(
        &self,
        note_id: &str,
        content: &str,
        base_dir: &Path,
    ) -> Result<String, AppError> {
        let mut out = String::with_capacity(content.len());
        let mut rest = content;
        while let Some(start) = find_image_start(rest) {
            let (prefix, after_marker) = rest.split_at(start);
            out.push_str(prefix);
            let Some(close_bracket) = after_marker.find(']') else {
                out.push_str(after_marker);
                return Ok(out);
            };
            let alt = &after_marker[2..close_bracket];
            let after_bracket = &after_marker[close_bracket + 1..];
            if !after_bracket.starts_with('(') {
                out.push_str(&after_marker[..close_bracket + 1]);
                rest = after_bracket;
                continue;
            }
            let Some(end_paren) = after_bracket.find(')') else {
                out.push_str(after_marker);
                return Ok(out);
            };
            let raw_src = after_bracket[1..end_paren].trim().trim_matches(['<', '>']);
            let (src_part, title_part) = split_src_title(raw_src);
            let is_local = !src_part.starts_with("http://")
                && !src_part.starts_with("https://")
                && !src_part.starts_with("data:")
                && !src_part.starts_with("assets/");
            let new_src = if is_local && !src_part.is_empty() {
                let candidate = base_dir.join(src_part);
                self.import_image_locked(note_id, &candidate).ok()
            } else {
                None
            };
            match new_src {
                Some(rel) => {
                    out.push_str("![");
                    out.push_str(alt);
                    out.push_str("](");
                    out.push_str(&rel);
                    if let Some(title) = title_part {
                        out.push(' ');
                        out.push_str(title);
                    }
                    out.push(')');
                }
                None => {
                    out.push_str(&after_marker[..close_bracket + 1]);
                    out.push_str(&after_bracket[..end_paren + 1]);
                }
            }
            rest = &after_bracket[end_paren + 1..];
        }
        out.push_str(rest);
        Ok(out)
    }

    /// 导出 `.md`：引用的图片拷贝到 `<导出目录>/<导出文件名>_assets/`，正文中链接同步改为相对路径。
    pub fn export_markdown(&self, id: &str, dest: &Path) -> Result<(), AppError> {
        let note = self.get(id)?;
        let parent = dest.parent().unwrap_or_else(|| Path::new("."));
        let stem = dest
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("便签")
            .to_string();
        let assets_folder = format!("{stem}_assets");
        let assets_dest = parent.join(&assets_folder);
        let note_assets = self.note_assets_dir(id);

        let mut out = String::with_capacity(note.content.len());
        let mut rest = note.content.as_str();
        while let Some(start) = find_image_start(rest) {
            let (prefix, after_marker) = rest.split_at(start);
            out.push_str(prefix);
            let Some(close_bracket) = after_marker.find(']') else {
                out.push_str(after_marker);
                return write_export(dest, &out);
            };
            let alt = &after_marker[2..close_bracket];
            let after_bracket = &after_marker[close_bracket + 1..];
            if !after_bracket.starts_with('(') {
                out.push_str(&after_marker[..close_bracket + 1]);
                rest = after_bracket;
                continue;
            }
            let Some(end_paren) = after_bracket.find(')') else {
                out.push_str(after_marker);
                return write_export(dest, &out);
            };
            let raw_src = after_bracket[1..end_paren].trim().trim_matches(['<', '>']);
            let (src_part, title_part) = split_src_title(raw_src);
            let mut exported = None;
            if let Some(file_name) =
                src_part.strip_prefix(&format!("{ASSETS_DIR}/{}/", safe_id(id)))
            {
                if !file_name.contains('/') && !file_name.contains('\\') {
                    let source_file = note_assets.join(file_name);
                    if source_file.exists() {
                        fs::create_dir_all(&assets_dest)?;
                        fs::copy(&source_file, assets_dest.join(file_name))?;
                        exported = Some(format!("{assets_folder}/{file_name}"));
                    }
                }
            }
            match exported {
                Some(new_src) => {
                    out.push_str("![");
                    out.push_str(alt);
                    out.push_str("](");
                    out.push_str(&new_src);
                    if let Some(title) = title_part {
                        out.push(' ');
                        out.push_str(title);
                    }
                    out.push(')');
                }
                None => {
                    out.push_str(&after_marker[..close_bracket + 1]);
                    out.push_str(&after_bracket[..end_paren + 1]);
                }
            }
            rest = &after_bracket[end_paren + 1..];
        }
        out.push_str(rest);
        write_export(dest, &out)
    }
}

fn write_export(dest: &Path, content: &str) -> Result<(), AppError> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(dest, content)?;
    Ok(())
}

/// 找到下一个 Markdown 图片起始位置 `![`。
fn find_image_start(text: &str) -> Option<usize> {
    text.find("![").filter(|&idx| idx + 1 < text.len())
}

/// 把 `src "title"` 拆成（src, 可选的 title 部分带引号）。
fn split_src_title(raw: &str) -> (&str, Option<&str>) {
    if let Some(space) = raw.find(char::is_whitespace) {
        (&raw[..space], Some(raw[space..].trim()))
    } else {
        (raw, None)
    }
}

fn read_note_file(path: &Path) -> Option<Note> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str::<Note>(&text).ok()
}

fn write_note_file(path: &Path, note: &Note) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(note)?;
    write_bytes_atomic(path, text.as_bytes())
}

fn normalize_tags(tags: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags {
        let cleaned = tag.trim().trim_start_matches('#').trim().to_string();
        if cleaned.is_empty() || out.iter().any(|existing| existing == &cleaned) {
            continue;
        }
        if cleaned.chars().count() > 32 {
            continue;
        }
        out.push(cleaned);
    }
    out
}

fn normalize_image_ext(ext: &str) -> Option<String> {
    let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    match lower.as_str() {
        "png" => Some("png".into()),
        "jpg" | "jpeg" => Some("jpg".into()),
        "gif" => Some("gif".into()),
        "webp" => Some("webp".into()),
        "bmp" => Some("bmp".into()),
        "svg" => Some("svg".into()),
        _ => None,
    }
}

/// 只允许 uuid 风格的便签 id 作为路径片段，防止路径穿越。
fn safe_id(id: &str) -> String {
    let cleaned: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "invalid".into()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_store(name: &str) -> (NoteStore, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("sujian-store-{name}-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        (NoteStore::new(&dir), dir)
    }

    #[test]
    fn create_list_get_save_delete() {
        let (store, dir) = temp_store("crud");
        assert!(store.list().unwrap().is_empty());

        let note = store.create().unwrap();
        assert_eq!(note.title, "");
        assert_eq!(store.list().unwrap().len(), 1);

        let meta = store
            .save(
                &note.id,
                NotePatch {
                    title: Some("第一条便签".into()),
                    content: Some("# 你好\n\n这是一段 **正文**。".into()),
                    tags: Some(vec![" 工作 ".into(), "#工作".into(), "".into()]),
                    pinned: Some(true),
                },
            )
            .unwrap();
        assert_eq!(meta.title, "第一条便签");
        assert_eq!(meta.tags, vec!["工作".to_string()]);
        assert!(meta.pinned);
        assert!(meta.preview.contains("你好"));

        let full = store.get(&note.id).unwrap();
        assert_eq!(full.content, "# 你好\n\n这是一段 **正文**。");
        assert_eq!(full.created_at, note.created_at);

        store.delete(&note.id).unwrap();
        assert!(store.get(&note.id).is_err());
        assert!(store.list().unwrap().is_empty());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn list_sorts_pinned_then_updated() {
        let (store, dir) = temp_store("sort");
        let a = store.create().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let b = store.create().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let c = store.create().unwrap();
        store
            .save(
                &a.id,
                NotePatch {
                    pinned: Some(true),
                    ..Default::default()
                },
            )
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        store
            .save(
                &b.id,
                NotePatch {
                    title: Some("后更新".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        let list = store.list().unwrap();
        assert_eq!(list[0].id, a.id, "置顶的排最前");
        assert_eq!(list[1].id, b.id, "未置顶的按更新时间倒序");
        assert_eq!(list[2].id, c.id);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn save_image_and_delete_note_removes_assets() {
        let (store, dir) = temp_store("images");
        let note = store.create().unwrap();
        let rel = store
            .save_image_bytes(&note.id, b"fake-png-bytes", "PNG")
            .unwrap();
        assert!(rel.starts_with(&format!("assets/{}/", note.id)));
        assert!(rel.ends_with(".png"));
        let abs = dir.join(&rel);
        assert!(abs.exists());
        store.delete(&note.id).unwrap();
        assert!(!abs.exists());
        assert!(!store.note_assets_dir(&note.id).exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_bad_image_ext_and_missing_note() {
        let (store, dir) = temp_store("images-bad");
        let note = store.create().unwrap();
        assert!(store.save_image_bytes(&note.id, b"x", "exe").is_err());
        assert!(store.save_image_bytes("no-such-note", b"x", "png").is_err());
        assert!(store.save_image_bytes(&note.id, b"", "png").is_err());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn import_image_copies_file() {
        let (store, dir) = temp_store("import-img");
        let note = store.create().unwrap();
        let src = dir.join("photo.JPEG");
        fs::write(&src, b"jpeg-bytes").unwrap();
        let rel = store.import_image(&note.id, &src).unwrap();
        assert!(rel.starts_with(&format!("assets/{}/", note.id)));
        assert!(rel.ends_with(".jpg"));
        assert_eq!(fs::read(dir.join(&rel)).unwrap(), b"jpeg-bytes");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn preview_strips_markdown() {
        let preview = make_preview("# 标题\n\n![图](assets/a/b.png)\n\n- 第一项 **加粗** 文字");
        assert!(!preview.contains("assets/"));
        assert!(!preview.contains("#"));
        assert!(preview.contains("标题"));
        assert!(preview.contains("第一项"));
        let long = "字".repeat(300);
        assert!(make_preview(&long).chars().count() <= PREVIEW_LIMIT + 1);
    }

    #[test]
    fn word_count_mixed_text() {
        assert_eq!(count_words("hello world"), 2);
        assert_eq!(count_words("你好世界"), 4);
        assert_eq!(count_words("hello 世界"), 3);
        assert_eq!(count_words(""), 0);
    }

    #[test]
    fn import_markdown_rewrites_relative_images() {
        let (store, dir) = temp_store("import-md");
        let src_dir = dir.join("src-md");
        fs::create_dir_all(src_dir.join("pics")).unwrap();
        fs::write(src_dir.join("pics/a.png"), b"png-a").unwrap();
        let md = src_dir.join("我的笔记.md");
        fs::write(
            &md,
            "正文\n\n![图一](pics/a.png)\n![远程](https://example.com/x.png)\n![缺失](pics/missing.png)\n",
        )
        .unwrap();

        let note = store.import_markdown(&md).unwrap();
        assert_eq!(note.title, "我的笔记");
        let expected_prefix = format!("![图一](assets/{}/", note.id);
        assert!(
            note.content.contains(&expected_prefix),
            "content={}",
            note.content
        );
        assert!(note.content.contains("![远程](https://example.com/x.png)"));
        assert!(note.content.contains("![缺失](pics/missing.png)"));
        let copied: Vec<_> = fs::read_dir(store.note_assets_dir(&note.id))
            .unwrap()
            .collect();
        assert_eq!(copied.len(), 1);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn export_markdown_copies_referenced_images_only() {
        let (store, dir) = temp_store("export-md");
        let note = store.create().unwrap();
        let rel_a = store.save_image_bytes(&note.id, b"a", "png").unwrap();
        let rel_b = store.save_image_bytes(&note.id, b"b", "png").unwrap();
        let other = store.create().unwrap();
        let rel_other = store.save_image_bytes(&other.id, b"o", "png").unwrap();
        let content = format!(
            "正文\n![A]({rel_a} \"标题\")\n![B]({rel_b})\n![外](https://example.com/x.png)\n![他]({rel_other})\n"
        );
        store
            .save(
                &note.id,
                NotePatch {
                    content: Some(content),
                    ..Default::default()
                },
            )
            .unwrap();

        let dest = dir.join("out/我的导出.md");
        store.export_markdown(&note.id, &dest).unwrap();
        let exported = fs::read_to_string(&dest).unwrap();
        let a_name = rel_a.rsplit('/').next().unwrap();
        let b_name = rel_b.rsplit('/').next().unwrap();
        assert!(exported.contains(&format!("![A](我的导出_assets/{a_name} \"标题\")")));
        assert!(exported.contains(&format!("![B](我的导出_assets/{b_name})")));
        assert!(exported.contains("![外](https://example.com/x.png)"));
        assert!(exported.contains(&format!("![他]({rel_other})")));
        let out_assets = dir.join("out/我的导出_assets");
        let names: Vec<String> = fs::read_dir(&out_assets)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names.len(), 2, "只拷贝本便签引用的图片: {names:?}");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn safe_id_blocks_path_traversal() {
        assert_eq!(safe_id("../etc/passwd"), "etcpasswd");
        assert_eq!(safe_id("abc-123"), "abc-123");
        assert_eq!(safe_id(""), "invalid");
    }

    #[test]
    fn search_matches_title_content_and_tags() {
        let (store, dir) = temp_store("search");
        let a = store.create().unwrap();
        let b = store.create().unwrap();
        let c = store.create().unwrap();
        store
            .save(
                &a.id,
                NotePatch {
                    title: Some("Grocery List".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        store
            .save(
                &b.id,
                NotePatch {
                    content: Some("记得买牛奶".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        store
            .save(
                &c.id,
                NotePatch {
                    tags: Some(vec!["灵感".into()]),
                    ..Default::default()
                },
            )
            .unwrap();

        let mut hits = store.search("grocery").unwrap();
        hits.sort();
        assert_eq!(hits, vec![a.id.clone()]);
        assert_eq!(store.search("牛奶").unwrap(), vec![b.id.clone()]);
        assert_eq!(store.search("灵感").unwrap(), vec![c.id.clone()]);
        assert!(store.search("   ").unwrap().is_empty());
        assert!(store.search("不存在的词").unwrap().is_empty());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn create_in_group_and_move_between_groups() {
        let (store, dir) = temp_store("groups");
        let g1 = store.create_in_group(Some("g1")).unwrap();
        let g2 = store.create().unwrap();
        assert_eq!(g1.group_id.as_deref(), Some("g1"));
        assert_eq!(g2.group_id, None);
        assert_eq!(
            store
                .list()
                .unwrap()
                .iter()
                .filter(|m| m.group_id.as_deref() == Some("g1"))
                .count(),
            1
        );
        // 移动 g1 → 未分组
        let moved = store.set_note_group(&g1.id, None).unwrap();
        assert_eq!(moved.group_id, None);
        // 批量迁移
        store
            .set_group_for_notes(std::slice::from_ref(&g2.id), Some("g1"))
            .unwrap();
        assert_eq!(store.get(&g2.id).unwrap().group_id.as_deref(), Some("g1"));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn migrate_data_dir_copies_notes_and_images_but_not_settings() {
        let (store, dir) = temp_store("migrate-src");
        let note = store.create().unwrap();
        store
            .save(
                &note.id,
                NotePatch {
                    title: Some("迁移".into()),
                    content: Some("hello".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        let rel = store.save_image_bytes(&note.id, b"img", "png").unwrap();
        fs::write(dir.join("settings.json"), "{}").unwrap();
        fs::write(dir.join("tiles.json"), "{}").unwrap();

        // 目标目录在源目录内部：应拒绝，避免递归复制
        let nested = dir.join("moved/into");
        let err = migrate_data_dir(&dir, &nested).unwrap_err();
        assert_eq!(err.code, "dataDir");
        fs::remove_dir_all(dir.join("moved")).ok();

        let target = dir.with_extension("moved");
        migrate_data_dir(&dir, &target).unwrap();
        assert!(!target.join("settings.json").exists());
        assert!(target.join("tiles.json").exists());
        let moved = NoteStore::new(&target);
        assert_eq!(moved.get(&note.id).unwrap().title, "迁移");
        assert!(target.join(rel).exists());

        // 同目录迁移是空操作
        migrate_data_dir(&target, &target).unwrap();
        fs::remove_dir_all(dir).ok();
        fs::remove_dir_all(target).ok();
    }

    #[test]
    fn merge_notes_combines_content_tags_and_assets() {
        let (store, dir) = temp_store("merge");
        let source = store.create().unwrap();
        let target = store.create().unwrap();
        let rel_s = store
            .save_image_bytes(&source.id, b"src-img", "png")
            .unwrap();
        let rel_t = store
            .save_image_bytes(&target.id, b"tgt-img", "png")
            .unwrap();
        store
            .save(
                &target.id,
                NotePatch {
                    title: Some("主便签".into()),
                    content: Some(format!("主内容\n![t]({rel_t})")),
                    tags: Some(vec!["共同".into(), "主标签".into()]),
                    ..Default::default()
                },
            )
            .unwrap();
        store
            .save(
                &source.id,
                NotePatch {
                    title: Some("被合并".into()),
                    content: Some(format!("附加内容\n![s]({rel_s}) 结尾")),
                    tags: Some(vec!["共同".into(), "副标签".into()]),
                    ..Default::default()
                },
            )
            .unwrap();

        let meta = store.merge_notes(&source.id, &target.id).unwrap();
        assert!(meta.title == "主便签");
        assert_eq!(meta.tags.len(), 3);
        assert!(meta.tags.contains(&"副标签".to_string()));

        let merged = store.get(&target.id).unwrap();
        assert!(merged.content.contains("主内容"));
        assert!(merged.content.contains("附加内容"));
        assert!(merged.content.contains("## 被合并"));
        assert!(merged.content.contains("---"));
        // source 的图片被复制到 target 的 assets 目录并重写链接
        assert!(!merged.content.contains(&rel_s));
        assert!(merged.content.contains(&format!("assets/{}/", target.id)));
        assert!(merged.content.contains("结尾"));
        // source 及其资源目录被删除
        assert!(store.get(&source.id).is_err());
        assert!(!dir.join(format!("assets/{}", source.id)).exists());
        // target 原有图片仍可用
        assert!(dir.join(&rel_t).exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn merge_notes_rejects_self_merge() {
        let (store, dir) = temp_store("merge-self");
        let note = store.create().unwrap();
        assert!(store.merge_notes(&note.id, &note.id).is_err());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn merge_into_empty_target_has_no_separator() {
        let (store, dir) = temp_store("merge-empty");
        let source = store.create().unwrap();
        let target = store.create().unwrap();
        store
            .save(
                &source.id,
                NotePatch {
                    content: Some("only source".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        store.merge_notes(&source.id, &target.id).unwrap();
        let merged = store.get(&target.id).unwrap();
        assert!(merged.content.contains("only source"));
        assert!(!merged.content.contains("---"));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn stale_expected_version_is_rejected_without_overwriting() {
        let (store, dir) = temp_store("conflict");
        let note = store.create().unwrap();
        let first = store
            .save_if_unchanged(
                &note.id,
                NotePatch {
                    content: Some("窗口 A 的修改".into()),
                    ..Default::default()
                },
                Some(note.updated_at),
            )
            .unwrap();
        assert!(
            first.updated_at > note.updated_at,
            "updatedAt must strictly increase"
        );

        // 窗口 B 仍拿着旧版本号 → 拒绝保存，磁盘内容保持窗口 A 的版本
        let err = store
            .save_if_unchanged(
                &note.id,
                NotePatch {
                    content: Some("窗口 B 用旧草稿覆盖".into()),
                    ..Default::default()
                },
                Some(note.updated_at),
            )
            .unwrap_err();
        assert_eq!(err.code, "conflict");
        assert_eq!(store.get(&note.id).unwrap().content, "窗口 A 的修改");

        // 带着最新版本号（窗口 B 重新打开后）可以正常保存，且同毫秒内连续保存也严格递增
        let second = store
            .save_if_unchanged(
                &note.id,
                NotePatch {
                    content: Some("窗口 B 重新打开后的修改".into()),
                    ..Default::default()
                },
                Some(first.updated_at),
            )
            .unwrap();
        assert!(second.updated_at > first.updated_at);
        assert_eq!(
            store.get(&note.id).unwrap().content,
            "窗口 B 重新打开后的修改"
        );

        // 不传版本号（兼容旧调用）仍可直接保存
        store
            .save(
                &note.id,
                NotePatch {
                    content: Some("无版本校验".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(store.get(&note.id).unwrap().content, "无版本校验");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn delete_moves_note_and_assets_to_trash_and_can_be_restored() {
        let (store, dir) = temp_store("trash");
        let note = store.create().unwrap();
        store
            .save(
                &note.id,
                NotePatch {
                    title: Some("要删除的便签".into()),
                    content: Some("带图片的正文".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        let rel = store
            .save_image_bytes(&note.id, &[1, 2, 3, 4], "png")
            .unwrap();
        let image_path = dir.join(&rel);
        assert!(image_path.exists());

        store.delete(&note.id).unwrap();
        assert!(store.get(&note.id).is_err());
        assert!(
            !image_path.exists(),
            "assets moved into trash together with the note"
        );
        let items = store.trash_list().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].note_id, note.id);
        assert_eq!(items[0].title, "要删除的便签");
        assert!(items[0].deleted_at > 0);

        // 同名便签存在时拒绝恢复，避免覆盖
        write_note_file(&store.note_path(&note.id), &note).unwrap();
        let err = store.trash_restore(&items[0].trash_id).unwrap_err();
        assert_eq!(err.code, "trash");
        fs::remove_file(store.note_path(&note.id)).unwrap();

        let meta = store.trash_restore(&items[0].trash_id).unwrap();
        assert_eq!(meta.title, "要删除的便签");
        assert!(store.trash_list().unwrap().is_empty());
        let restored = store.get(&note.id).unwrap();
        assert_eq!(restored.content, "带图片的正文");
        assert!(
            dir.join(&rel).exists(),
            "image restored under the same relative path"
        );

        // 合并删除的 source 不进入回收站
        let a = store.create().unwrap();
        let b = store.create().unwrap();
        store.merge_notes(&a.id, &b.id).unwrap();
        assert!(store.trash_list().unwrap().is_empty());

        // 回收站可清空
        let c = store.create().unwrap();
        store.delete(&c.id).unwrap();
        assert_eq!(store.trash_list().unwrap().len(), 1);
        store.trash_empty().unwrap();
        assert!(store.trash_list().unwrap().is_empty());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn corrupt_note_files_are_quarantined_not_silently_hidden() {
        let (store, dir) = temp_store("corrupt");
        let good = store.create().unwrap();
        let notes = store.notes_dir();
        fs::create_dir_all(&notes).unwrap();
        fs::write(notes.join("broken.json"), "{ not json").unwrap();
        fs::write(notes.join("truncated.json"), r#"{"id":"x""#).unwrap();
        // 列表读取时会跳过损坏文件，但仍应有一个正常便签
        assert_eq!(store.list().unwrap().len(), 1);

        let mut quarantined = store.quarantine_corrupt();
        quarantined.sort();
        assert_eq!(
            quarantined,
            vec!["broken.json".to_string(), "truncated.json".to_string()]
        );
        assert!(!notes.join("broken.json").exists());
        assert!(!notes.join("truncated.json").exists());
        assert!(store.notes_dir().join(format!("{}.json", good.id)).exists());
        let corrupt_count = fs::read_dir(dir.join(CORRUPT_DIR)).unwrap().count();
        assert_eq!(corrupt_count, 2);
        assert_eq!(store.list().unwrap().len(), 1);
        // 再次扫描不会重复隔离
        assert!(store.quarantine_corrupt().is_empty());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn migration_merges_without_clobbering_unrelated_target_files() {
        let (store, from) = temp_store("migrate-src");
        let note = store.create().unwrap();
        store
            .save(
                &note.id,
                NotePatch {
                    title: Some("新目录里的内容".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        let rel = store.save_image_bytes(&note.id, &[9, 9], "png").unwrap();
        fs::create_dir_all(from.join(crate::board::BOARDS_DIR)).unwrap();
        fs::write(
            from.join(crate::board::BOARDS_DIR).join("g1.json"),
            "src-board",
        )
        .unwrap();
        fs::create_dir_all(from.join(TRASH_DIR)).unwrap();
        fs::write(from.join(TRASH_DIR).join("old"), "trash").unwrap();
        fs::create_dir_all(from.join(CORRUPT_DIR)).unwrap();
        fs::write(from.join(CORRUPT_DIR).join("old"), "corrupt").unwrap();
        fs::create_dir_all(from.join(crate::backup::BACKUP_DIR).join("auto")).unwrap();
        fs::write(
            from.join(crate::backup::BACKUP_DIR)
                .join("auto")
                .join("auto-old.zip"),
            "old-backup",
        )
        .unwrap();
        fs::write(
            from.join(crate::settings::SETTINGS_FILE),
            r#"{"source":true}"#,
        )
        .unwrap();

        let to = from
            .join("..")
            .join(format!("sujian-migrate-dst-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(to.join("notes")).unwrap();
        fs::write(
            to.join("notes").join(format!("{}.json", note.id)),
            "旧目录里的旧版本",
        )
        .unwrap();
        fs::write(
            to.join("notes").join("target-only.json"),
            "只存在于目标目录",
        )
        .unwrap();
        fs::write(
            to.join(crate::settings::SETTINGS_FILE),
            r#"{"target":true}"#,
        )
        .unwrap();
        fs::create_dir_all(to.join(crate::board::BOARDS_DIR)).unwrap();
        fs::write(
            to.join(crate::board::BOARDS_DIR).join("keep.json"),
            "target-board",
        )
        .unwrap();

        migrate_data_dir(&from, &to).unwrap();

        // 源里有同名便签 → 目标旧版本被替换成源版本；源里没有的目标文件保留
        assert!(store.get(&note.id).is_ok());
        let migrated: Note = serde_json::from_str(
            &fs::read_to_string(to.join("notes").join(format!("{}.json", note.id))).unwrap(),
        )
        .unwrap();
        assert_eq!(migrated.title, "新目录里的内容");
        assert!(to.join("notes").join("target-only.json").exists());
        assert!(to.join(&rel).exists());
        assert_eq!(
            fs::read_to_string(to.join(crate::board::BOARDS_DIR).join("g1.json")).unwrap(),
            "src-board"
        );
        assert!(to.join(crate::board::BOARDS_DIR).join("keep.json").exists());
        // settings.json 由各自位置管理，迁移不覆盖目标设置
        assert_eq!(
            fs::read_to_string(to.join(crate::settings::SETTINGS_FILE)).unwrap(),
            r#"{"target":true}"#
        );
        // 回收站 / 损坏隔离区 / 备份 / 临时目录不随迁移复制
        assert!(!to.join(TRASH_DIR).exists());
        assert!(!to.join(CORRUPT_DIR).exists());
        assert!(!to.join(crate::backup::BACKUP_DIR).exists());
        let leftovers: Vec<_> = fs::read_dir(&to)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.starts_with(".sujian-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "unexpected leftover dirs: {leftovers:?}"
        );
        // 源目录保持不变
        assert!(from.join(TRASH_DIR).exists());
        fs::remove_dir_all(&to).ok();
        fs::remove_dir_all(&from).ok();
    }

    #[test]
    fn migration_rejects_target_inside_source() {
        let (_store, from) = temp_store("migrate-nested");
        let nested = from.join("inner");
        let err = migrate_data_dir(&from, &nested).unwrap_err();
        assert_eq!(err.code, "dataDir");
        fs::remove_dir_all(&from).ok();
    }
}
