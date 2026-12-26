//! 整库备份与恢复：把便签、图片、分组、脑图与磁贴布局打包为 zip，并支持校验后安全恢复。
//!
//! 本模块不依赖 Tauri，可用 `cargo test` 直接测试。

use crate::error::AppError;
use crate::settings::Settings;
use crate::store::now_ms;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use time::{OffsetDateTime, UtcOffset};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const BACKUP_FORMAT: &str = "sujian-backup";
pub const BACKUP_VERSION: u32 = 1;
pub const BACKUP_DIR: &str = "backups";
const MANIFEST_FILE: &str = "manifest.json";
const AUTO_DIR: &str = "auto";
const AUTO_KEEP: usize = 5;
const AUTO_INTERVAL_MS: u64 = 24 * 60 * 60 * 1000;
const MAX_ENTRIES: usize = 100_000;
const MAX_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 64 * 1024;

/// 备份会打包的数据目录顶层条目；恢复时这些条目会被整体替换。
const MANAGED_ENTRIES: &[&str] = &[
    "notes",
    "assets",
    "boards",
    "groups.json",
    "board.json",
    "tiles.json",
    "settings.json",
];
const DATA_DIRS: &[&str] = &["notes", "assets", "boards"];
const DATA_FILES: &[&str] = &["groups.json", "board.json", "tiles.json", "settings.json"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format: String,
    pub version: u32,
    pub app_version: String,
    pub created_at: i64,
    pub note_count: usize,
    pub image_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub note_count: usize,
    pub image_count: usize,
    pub total_bytes: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreInfo {
    pub note_count: usize,
    pub image_count: usize,
    /// 恢复前旧数据的安全快照目录；旧数据为空时为 None。
    pub snapshot_path: Option<String>,
    pub restored_at: i64,
    /// 备份中包含设置文件（恢复时应用了其中的外观/快捷键/自动备份设置，保留当前存储位置）。
    pub has_settings: bool,
    /// 恢复后无法解析、被移入 corrupt/ 的便签文件名。
    pub quarantined: Vec<String>,
}

pub fn backup_root(data_dir: &Path) -> PathBuf {
    data_dir.join(BACKUP_DIR)
}

pub fn auto_backup_dir(data_dir: &Path) -> PathBuf {
    backup_root(data_dir).join(AUTO_DIR)
}

fn local_offset() -> UtcOffset {
    OffsetDateTime::now_local()
        .map(|dt| dt.offset())
        .unwrap_or(UtcOffset::UTC)
}

/// 本地时间标签 `YYYYMMDD-HHMMSS`，用于备份与快照文件名。
pub fn timestamp_label(ms: i64) -> String {
    let dt = OffsetDateTime::from_unix_timestamp(ms.div_euclid(1000))
        .unwrap_or(OffsetDateTime::UNIX_EPOCH)
        .to_offset(local_offset());
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        dt.year(),
        u8::from(dt.month()),
        dt.day(),
        dt.hour(),
        dt.minute(),
        dt.second()
    )
}

fn zip_error(err: zip::result::ZipError) -> AppError {
    AppError::new("backup", format!("备份文件处理失败：{err}"))
}

fn collect_files(root: &Path, rel: &str, out: &mut Vec<(String, PathBuf)>) -> io::Result<()> {
    let dir = root.join(rel);
    if !dir.is_dir() {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(&dir)?.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let child_rel = format!("{rel}/{name}");
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_files(root, &child_rel, out)?;
        } else if file_type.is_file() {
            out.push((child_rel, entry.path()));
        }
    }
    Ok(())
}

fn is_inside(path: &Path, root: &Path) -> bool {
    path == root || path.starts_with(root)
}

/// 导出整库备份到 `dest`（zip）。导出前调用方应确保所有窗口已落盘。
pub fn export_backup(
    data_dir: &Path,
    dest: &Path,
    settings: &Settings,
    app_version: &str,
) -> Result<BackupInfo, AppError> {
    let dest_parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dest_parent)?;

    // 备份可以放进数据目录的 backups/ 下（自动备份即如此），但不能落在受管理的数据条目里，
    // 否则会把自己写进自己。
    let data_canon = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let parent_canon = fs::canonicalize(dest_parent).unwrap_or_else(|_| dest_parent.to_path_buf());
    let backups_canon = data_canon.join(BACKUP_DIR);
    if is_inside(&parent_canon, &data_canon) && !is_inside(&parent_canon, &backups_canon) {
        return Err(AppError::new(
            "backup",
            "备份文件不能保存在数据目录内部，请选择其他位置",
        ));
    }

    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for dir in DATA_DIRS {
        collect_files(data_dir, dir, &mut files)
            .map_err(|err| AppError::new("backup", format!("读取数据目录失败（{dir}）：{err}")))?;
    }
    for file in DATA_FILES {
        let path = data_dir.join(file);
        if path.is_file() {
            files.push(((*file).to_string(), path));
        }
    }
    let note_count = files
        .iter()
        .filter(|(name, _)| name.starts_with("notes/") && name.ends_with(".json"))
        .count();
    let image_count = files
        .iter()
        .filter(|(name, _)| name.starts_with("assets/"))
        .count();

    let created_at = now_ms();
    let manifest = BackupManifest {
        format: BACKUP_FORMAT.into(),
        version: BACKUP_VERSION,
        app_version: app_version.into(),
        created_at,
        note_count,
        image_count,
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
    // 备份里的设置去掉 dataDir：恢复时保留目标机器当前的存储位置
    let mut archived_settings = settings.clone();
    archived_settings.data_dir = None;
    let settings_bytes = serde_json::to_vec_pretty(&archived_settings)?;

    let tmp = dest_parent.join(format!(".sujian-backup-{}.tmp", Uuid::new_v4().simple()));
    let written = (|| -> Result<u64, AppError> {
        let file = File::create(&tmp)?;
        let mut zip = ZipWriter::new(BufWriter::new(file));
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);
        zip.start_file(MANIFEST_FILE, options).map_err(zip_error)?;
        zip.write_all(&manifest_bytes)?;
        zip.start_file("settings.json", options)
            .map_err(zip_error)?;
        zip.write_all(&settings_bytes)?;
        for (name, path) in &files {
            if name == "settings.json" {
                continue;
            }
            zip.start_file(name.as_str(), options).map_err(zip_error)?;
            let mut source = File::open(path)?;
            io::copy(&mut source, &mut zip)?;
        }
        let writer = zip.finish().map_err(zip_error)?;
        let file = writer
            .into_inner()
            .map_err(|err| AppError::new("backup", format!("写入备份失败：{}", err.error())))?;
        file.sync_all()?;
        let size = file.metadata()?.len();
        drop(file);
        fs::rename(&tmp, dest)?;
        Ok(size)
    })();
    let total_bytes = match written {
        Ok(size) => size,
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            return Err(err);
        }
    };

    Ok(BackupInfo {
        path: dest.to_string_lossy().into_owned(),
        note_count,
        image_count,
        total_bytes,
        created_at,
    })
}

fn read_manifest(archive: &mut ZipArchive<File>) -> Result<BackupManifest, AppError> {
    let entry = archive.by_name(MANIFEST_FILE).map_err(|_| {
        AppError::new(
            "backup",
            "备份文件缺少 manifest.json，可能不是素笺导出的备份",
        )
    })?;
    let mut text = String::new();
    entry
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|_| AppError::new("backup", "无法读取备份清单"))?;
    if text.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(AppError::new("backup", "备份清单异常"));
    }
    let manifest: BackupManifest =
        serde_json::from_str(&text).map_err(|_| AppError::new("backup", "备份清单格式损坏"))?;
    if manifest.format != BACKUP_FORMAT {
        return Err(AppError::new(
            "backup",
            "不是素笺备份文件（清单格式不匹配）",
        ));
    }
    if manifest.version > BACKUP_VERSION {
        return Err(AppError::new(
            "backup",
            format!(
                "该备份由更新版本的素笺创建（备份格式 v{}），请先升级应用后再恢复",
                manifest.version
            ),
        ));
    }
    Ok(manifest)
}

/// 读取备份清单并校验是否为受支持的素笺备份。
pub fn inspect_backup(archive: &Path) -> Result<BackupManifest, AppError> {
    let file = File::open(archive)
        .map_err(|err| AppError::new("backup", format!("无法打开备份文件：{err}")))?;
    let mut zip = ZipArchive::new(file)
        .map_err(|err| AppError::new("backup", format!("不是有效的 zip 文件：{err}")))?;
    read_manifest(&mut zip)
}

/// 校验 zip 内的相对路径：只允许受管理的顶层条目，拒绝绝对路径、`..`、反斜杠与盘符。
fn sanitize_entry_name(raw: &str) -> Option<String> {
    if raw.is_empty()
        || raw.starts_with('/')
        || raw.contains('\\')
        || raw.contains(':')
        || raw.contains('\0')
    {
        return None;
    }
    let mut parts = Vec::new();
    for part in raw.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        parts.push(part);
    }
    let top = parts.first()?;
    let allowed = match *top {
        "notes" | "assets" | "boards" => parts.len() >= 2,
        "groups.json" | "board.json" | "tiles.json" | "settings.json" => parts.len() == 1,
        _ => false,
    };
    if !allowed {
        return None;
    }
    Some(parts.join("/"))
}

fn remove_path(path: &Path) {
    if path.is_dir() {
        let _ = fs::remove_dir_all(path);
    } else {
        let _ = fs::remove_file(path);
    }
}

fn unique_snapshot_dir(data_dir: &Path) -> PathBuf {
    let root = backup_root(data_dir);
    let base = format!("pre-restore-{}", timestamp_label(now_ms()));
    let mut candidate = root.join(&base);
    let mut seq = 2;
    while candidate.exists() {
        candidate = root.join(format!("{base}-{seq}"));
        seq += 1;
    }
    candidate
}

/// 把当前数据目录中的受管理条目整体换出到安全快照，再把 staging 中的新数据换入。
/// 任一步失败都会回滚到原状；返回快照目录（旧数据为空时为 None）。
fn swap_into_data_dir(data_dir: &Path, staging: &Path) -> Result<Option<PathBuf>, AppError> {
    let snapshot = unique_snapshot_dir(data_dir);
    let mut moved_out: Vec<&str> = Vec::new();
    let mut placed: Vec<&str> = Vec::new();
    let result = (|| -> Result<(), AppError> {
        fs::create_dir_all(&snapshot)?;
        for name in MANAGED_ENTRIES {
            let src = data_dir.join(name);
            if src.exists() {
                fs::rename(&src, snapshot.join(name))?;
                moved_out.push(name);
            }
        }
        for name in MANAGED_ENTRIES {
            let src = staging.join(name);
            if src.exists() {
                fs::rename(&src, data_dir.join(name))?;
                placed.push(name);
            }
        }
        Ok(())
    })();
    if let Err(err) = result {
        for name in placed.iter().rev() {
            remove_path(&data_dir.join(name));
        }
        for name in moved_out.iter().rev() {
            let _ = fs::rename(snapshot.join(name), data_dir.join(name));
        }
        let _ = fs::remove_dir_all(&snapshot);
        return Err(err);
    }
    if moved_out.is_empty() {
        let _ = fs::remove_dir_all(&snapshot);
        Ok(None)
    } else {
        Ok(Some(snapshot))
    }
}

/// 从备份 zip 恢复整库：先完整解压校验到 staging，再把当前数据移入安全快照后换入。
/// 校验失败或中途出错时当前数据目录保持原样。
pub fn restore_backup(data_dir: &Path, archive: &Path) -> Result<RestoreInfo, AppError> {
    let file = File::open(archive)
        .map_err(|err| AppError::new("backup", format!("无法打开备份文件：{err}")))?;
    let mut zip = ZipArchive::new(file)
        .map_err(|err| AppError::new("backup", format!("不是有效的 zip 文件：{err}")))?;
    let _manifest = read_manifest(&mut zip)?;
    if zip.len() > MAX_ENTRIES {
        return Err(AppError::new("backup", "备份内文件数量异常，已拒绝恢复"));
    }

    fs::create_dir_all(data_dir)?;
    let staging = data_dir.join(format!(".sujian-restore-{}", Uuid::new_v4().simple()));
    let extracted = (|| -> Result<(usize, usize), AppError> {
        fs::create_dir_all(&staging)?;
        let mut total_written: u64 = 0;
        let mut note_count = 0usize;
        let mut image_count = 0usize;
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index).map_err(zip_error)?;
            if entry.is_dir() {
                continue;
            }
            let raw_name = entry.name().to_string();
            if raw_name == MANIFEST_FILE {
                continue;
            }
            let name = sanitize_entry_name(&raw_name).ok_or_else(|| {
                AppError::new("backup", format!("备份包含不安全的条目：{raw_name}"))
            })?;
            if let Some(mode) = entry.unix_mode() {
                if mode & 0o170000 == 0o120000 {
                    return Err(AppError::new(
                        "backup",
                        format!("备份包含不安全的符号链接：{raw_name}"),
                    ));
                }
            }
            let dest = staging.join(&name);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&dest)?;
            let budget = MAX_TOTAL_BYTES.saturating_sub(total_written);
            let copied = io::copy(&mut (&mut entry).take(budget + 1), &mut out)?;
            if copied > budget {
                return Err(AppError::new("backup", "备份解压后体积过大，已中止恢复"));
            }
            total_written += copied;
            if name.starts_with("notes/") && name.ends_with(".json") {
                note_count += 1;
            } else if name.starts_with("assets/") {
                image_count += 1;
            }
        }
        Ok((note_count, image_count))
    })();
    let (note_count, image_count) = match extracted {
        Ok(counts) => counts,
        Err(err) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(err);
        }
    };

    let has_settings = staging.join("settings.json").exists();
    let snapshot = match swap_into_data_dir(data_dir, &staging) {
        Ok(snapshot) => snapshot,
        Err(err) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(err);
        }
    };
    let _ = fs::remove_dir_all(&staging);

    Ok(RestoreInfo {
        note_count,
        image_count,
        snapshot_path: snapshot.map(|path| path.to_string_lossy().into_owned()),
        restored_at: now_ms(),
        has_settings,
        quarantined: Vec::new(),
    })
}

fn is_auto_backup_name(name: &str) -> bool {
    name.starts_with("auto-") && name.ends_with(".zip")
}

fn latest_auto_backup(dir: &Path) -> Option<SystemTime> {
    fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|entry| is_auto_backup_name(&entry.file_name().to_string_lossy()))
        .filter_map(|entry| entry.metadata().ok()?.modified().ok())
        .max()
}

fn prune_auto_backups(dir: &Path, keep: usize) {
    let mut names: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| is_auto_backup_name(name))
        .collect();
    names.sort();
    if names.len() > keep {
        for name in &names[..names.len() - keep] {
            let _ = fs::remove_file(dir.join(name));
        }
    }
}

/// 启动时的自动备份：开启且距上次自动备份超过 24 小时才生成，保留最近 5 份。
/// 失败时静默返回 None，不影响应用启动。
pub fn run_auto_backup(data_dir: &Path, settings: &Settings, app_version: &str) -> Option<PathBuf> {
    if !settings.auto_backup {
        return None;
    }
    let dir = auto_backup_dir(data_dir);
    fs::create_dir_all(&dir).ok()?;
    if let Some(latest) = latest_auto_backup(&dir) {
        let age = SystemTime::now().duration_since(latest).unwrap_or_default();
        if age < Duration::from_millis(AUTO_INTERVAL_MS) {
            return None;
        }
    }
    let dest = dir.join(format!("auto-{}.zip", timestamp_label(now_ms())));
    let info = export_backup(data_dir, &dest, settings, app_version).ok()?;
    prune_auto_backups(&dir, AUTO_KEEP);
    Some(PathBuf::from(info.path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{NotePatch, NoteStore};

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sujian-backup-{tag}-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_library(data_dir: &Path) -> (String, String) {
        let store = NoteStore::new(data_dir);
        let note = store.create().unwrap();
        let meta = store
            .save(
                &note.id,
                NotePatch {
                    title: Some("备份测试".into()),
                    content: Some("正文".into()),
                    tags: Some(vec!["测试".into()]),
                    pinned: Some(false),
                },
            )
            .unwrap();
        let rel = store
            .save_image_bytes(&meta.id, b"fake-png-bytes", "png")
            .unwrap();
        fs::write(data_dir.join("groups.json"), r#"{"version":1,"groups":[]}"#).unwrap();
        fs::write(data_dir.join("board.json"), r#"{"version":1}"#).unwrap();
        fs::write(
            data_dir.join("tiles.json"),
            r#"{"n1":{"x":1,"y":2,"width":3,"height":4}}"#,
        )
        .unwrap();
        (meta.id, rel)
    }

    #[test]
    fn export_and_restore_roundtrip_with_snapshot() {
        let root = temp_dir("roundtrip");
        let data = root.join("data");
        let out = root.join("out");
        fs::create_dir_all(&data).unwrap();
        let (note_id, image_rel) = seed_library(&data);
        let settings = Settings::default();
        let dest = out.join("backup.zip");
        let info = export_backup(&data, &dest, &settings, "0.1.0").unwrap();
        assert_eq!(info.note_count, 1);
        assert_eq!(info.image_count, 1);
        assert!(info.total_bytes > 0);

        let manifest = inspect_backup(&dest).unwrap();
        assert_eq!(manifest.format, BACKUP_FORMAT);
        assert_eq!(manifest.version, BACKUP_VERSION);
        assert_eq!(manifest.note_count, 1);

        // 导出后改动当前数据：新增一条便签并删掉原来的便签
        let store = NoteStore::new(&data);
        let extra = store.create().unwrap();
        store.delete(&note_id).unwrap();

        let restored = restore_backup(&data, &dest).unwrap();
        assert_eq!(restored.note_count, 1);
        assert_eq!(restored.image_count, 1);
        assert!(restored.has_settings);
        let snapshot = restored.snapshot_path.expect("old data snapshot");
        assert!(Path::new(&snapshot).is_dir());
        assert!(Path::new(&snapshot)
            .join("notes")
            .join(format!("{}.json", extra.id))
            .exists());

        // 恢复后原便签与图片回来了，导出后新增的便签被替换掉
        let store = NoteStore::new(&data);
        assert!(store.get(&note_id).is_ok());
        assert!(store.get(&extra.id).is_err());
        assert!(data.join(&image_rel).exists());
        assert!(!data.join(".sujian-restore-tmp").exists());
        // 备份里的设置不含 dataDir
        let archived: Settings =
            serde_json::from_slice(&fs::read(data.join("settings.json")).unwrap()).unwrap();
        assert_eq!(archived.data_dir, None);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn restore_rejects_path_traversal_and_foreign_archives() {
        let root = temp_dir("unsafe");
        let data = root.join("data");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("keep.txt"), b"keep").unwrap();

        // 构造一个包含 ../evil.txt 的恶意 zip
        let evil = root.join("evil.zip");
        {
            let file = File::create(&evil).unwrap();
            let mut zip = ZipWriter::new(BufWriter::new(file));
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            let manifest = BackupManifest {
                format: BACKUP_FORMAT.into(),
                version: BACKUP_VERSION,
                app_version: "0.1.0".into(),
                created_at: 0,
                note_count: 0,
                image_count: 0,
            };
            zip.start_file(MANIFEST_FILE, options).unwrap();
            zip.write_all(serde_json::to_string(&manifest).unwrap().as_bytes())
                .unwrap();
            zip.start_file("../evil.txt", options).unwrap();
            zip.write_all(b"oops").unwrap();
            zip.finish().unwrap();
        }
        let err = restore_backup(&data, &evil).unwrap_err();
        assert_eq!(err.code, "backup");
        assert!(!root.join("evil.txt").exists());
        assert!(data.join("keep.txt").exists());

        // 非备份 zip：缺少 manifest
        let foreign = root.join("foreign.zip");
        {
            let file = File::create(&foreign).unwrap();
            let mut zip = ZipWriter::new(BufWriter::new(file));
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zip.start_file("notes/a.json", options).unwrap();
            zip.write_all(b"{}").unwrap();
            zip.finish().unwrap();
        }
        assert_eq!(inspect_backup(&foreign).unwrap_err().code, "backup");
        assert_eq!(restore_backup(&data, &foreign).unwrap_err().code, "backup");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn export_rejects_destination_inside_managed_data_but_allows_backups_dir() {
        let root = temp_dir("dest-check");
        let data = root.join("data");
        fs::create_dir_all(data.join("notes")).unwrap();
        let settings = Settings::default();
        assert!(
            export_backup(&data, &data.join("notes").join("x.zip"), &settings, "0.1.0").is_err()
        );
        let auto_dest = auto_backup_dir(&data).join("manual.zip");
        assert!(export_backup(&data, &auto_dest, &settings, "0.1.0").is_ok());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn auto_backup_respects_switch_interval_and_retention() {
        let root = temp_dir("auto");
        let data = root.join("data");
        fs::create_dir_all(&data).unwrap();
        seed_library(&data);

        let mut settings = Settings {
            auto_backup: false,
            ..Default::default()
        };
        assert!(run_auto_backup(&data, &settings, "0.1.0").is_none());

        settings.auto_backup = true;
        let first = run_auto_backup(&data, &settings, "0.1.0").expect("first auto backup");
        assert!(first.exists());
        // 24 小时内不会重复生成
        assert!(run_auto_backup(&data, &settings, "0.1.0").is_none());

        // 保留最近 5 份：放入 7 个旧文件后修剪
        let dir = auto_backup_dir(&data);
        for index in 0..7 {
            fs::write(dir.join(format!("auto-2026010{index}-000000.zip")), b"old").unwrap();
        }
        prune_auto_backups(&dir, AUTO_KEEP);
        let mut remaining: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        remaining.sort();
        assert_eq!(remaining.len(), AUTO_KEEP);
        assert!(!dir.join("auto-20260100-000000.zip").exists());
        assert!(dir.join("auto-20260103-000000.zip").exists());
        assert!(first.exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn restore_reports_empty_snapshot_and_ignores_backups_dir() {
        let root = temp_dir("empty");
        let data = root.join("data");
        let out = root.join("out");
        fs::create_dir_all(&data).unwrap();
        seed_library(&data);
        let dest = out.join("b.zip");
        export_backup(&data, &dest, &Settings::default(), "0.1.0").unwrap();

        // 数据目录里已有 backups/ 快照与 trash/ 时，恢复不应把它们当作旧数据移走
        let auto_file = auto_backup_dir(&data).join("auto-keep.zip");
        fs::create_dir_all(auto_file.parent().unwrap()).unwrap();
        fs::write(&auto_file, b"keep").unwrap();
        fs::write(data.join("trash.txt"), b"untouched").unwrap();

        restore_backup(&data, &dest).unwrap();
        assert!(auto_file.exists());
        assert!(data.join("trash.txt").exists());
        assert!(data.join(crate::store::NOTES_DIR).is_dir());
        fs::remove_dir_all(root).ok();
    }
}
