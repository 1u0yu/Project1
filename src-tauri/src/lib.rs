//! 素笺后端入口：状态管理、Tauri 命令、插件与事件。

mod atomic;
mod backup;
mod board;
mod desktop;
mod error;
mod groups;
mod settings;
mod shortcut;
mod store;

use error::AppError;
use settings::Settings;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use store::{Note, NoteMeta, NotePatch, NoteStore, TrashItem};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;

pub const NOTES_CHANGED_EVENT: &str = "notes-changed";

pub struct AppState {
    /// 默认应用数据目录：settings.json 永远保存在这里。
    pub default_data_dir: PathBuf,
    /// 当前生效的数据目录（默认目录或用户自定义目录）。
    pub data_dir: Mutex<PathBuf>,
    pub store: Mutex<NoteStore>,
    pub settings: Mutex<Settings>,
    /// 磁贴窗口移动/缩放事件的节流时间戳：window label -> 上次保存时间
    pub tile_save_last: Mutex<HashMap<String, Instant>>,
    /// 脑图拓扑的内存副本：key 为分组 id，空串表示未分组（board.json）。
    /// 分组脑图存于 `boards/<groupId>.json`；桌面模式不读写也不加载正文
    pub boards: Mutex<HashMap<String, board::Board>>,
    /// 启动/切换数据目录时被移入 corrupt/ 的损坏便签文件名（用于提示用户）
    pub health: Mutex<DataHealth>,
    /// 正在等待各窗口确认保存的请求（见 flush_all_windows）
    pub(crate) flushes: Mutex<HashMap<u64, FlushWaiter>>,
}

/// 数据健康信息：本次会话中被隔离的损坏便签文件名。
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataHealth {
    pub corrupt_files: Vec<String>,
}

pub(crate) struct FlushWaiter {
    pending: usize,
    ok: bool,
    tx: Option<oneshot::Sender<bool>>,
}

static FLUSH_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, serde::Serialize)]
struct FlushRequest {
    id: u64,
}

/// 让所有窗口立即保存各自的未落盘内容，并等待每个窗口回执；任一窗口保存失败或超时返回 false。
/// 前端监听 `flush-request`，保存完成后调用 `flush_ack(id, ok)`。
pub(crate) async fn flush_all_windows(app: &AppHandle) -> bool {
    let window_count = app.webview_windows().len();
    if window_count == 0 {
        return true;
    }
    let id = FLUSH_SEQ.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel::<bool>();
    {
        let state = app.state::<AppState>();
        let Ok(mut map) = state.flushes.lock() else {
            return false;
        };
        map.insert(
            id,
            FlushWaiter {
                pending: window_count,
                ok: true,
                tx: Some(tx),
            },
        );
    }
    let _ = app.emit("flush-request", FlushRequest { id });
    match tokio::time::timeout(Duration::from_secs(4), rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => false,
        Err(_) => {
            if let Ok(mut map) = app.state::<AppState>().flushes.lock() {
                map.remove(&id);
            }
            false
        }
    }
}

#[tauri::command]
fn flush_ack(state: State<AppState>, id: u64, ok: bool) {
    let mut map = match state.flushes.lock() {
        Ok(guard) => guard,
        Err(_) => return,
    };
    let finished = match map.get_mut(&id) {
        Some(waiter) => {
            waiter.pending = waiter.pending.saturating_sub(1);
            waiter.ok = waiter.ok && ok;
            if waiter.pending == 0 {
                Some(waiter.ok)
            } else {
                None
            }
        }
        None => None,
    };
    if let Some(result) = finished {
        if let Some(waiter) = map.remove(&id) {
            if let Some(tx) = waiter.tx {
                let _ = tx.send(result);
            }
        }
    }
}

#[tauri::command]
fn data_health(state: State<AppState>) -> Result<DataHealth, AppError> {
    state
        .health
        .lock()
        .map(|health| health.clone())
        .map_err(|_| AppError::new("state", "健康状态锁失效"))
}

impl AppState {
    fn store(&self) -> Result<NoteStore, AppError> {
        self.store
            .lock()
            .map(|guard| guard.clone())
            .map_err(|_| AppError::new("state", "存储状态锁失效"))
    }

    fn current_data_dir(&self) -> Result<PathBuf, AppError> {
        self.data_dir
            .lock()
            .map(|guard| guard.clone())
            .map_err(|_| AppError::new("state", "数据目录状态锁失效"))
    }

    /// 便签所属分组 id（None 表示未分组）。
    pub(crate) fn note_group(&self, note_id: &str) -> Option<String> {
        self.store
            .lock()
            .ok()
            .and_then(|store| store.get(note_id).ok())
            .and_then(|note| note.group_id)
    }
}

/// 分组脑图在内存 map 与磁盘文件中的 key：空串表示未分组。
pub(crate) fn board_key(group: Option<&str>) -> String {
    group.unwrap_or_default().to_string()
}

/// 前端把「未分组」传成空串或 null，这里统一成 None。
fn normalize_group_arg(group: Option<String>) -> Option<String> {
    group.filter(|g| !g.is_empty())
}

/// 某分组内的便签 id 集合（group 为 None 表示未分组）。
fn valid_ids_for(store: &NoteStore, group: Option<&str>) -> HashSet<String> {
    store
        .list()
        .unwrap_or_default()
        .into_iter()
        .filter(|meta| meta.group_id.as_deref() == group)
        .map(|meta| meta.id)
        .collect()
}

/// 取某分组的脑图（内存没有则从磁盘加载并按该组便签清理）。调用方需持有 boards 锁。
pub(crate) fn ensure_board(
    map: &mut HashMap<String, board::Board>,
    data_dir: &Path,
    key: &str,
    valid: &HashSet<String>,
) -> board::Board {
    if let Some(existing) = map.get(key) {
        return existing.clone();
    }
    let loaded = board::sanitize_board(board::load_board_for(data_dir, key), valid);
    map.insert(key.to_string(), loaded.clone());
    loaded
}

/// 启动或切换数据目录时载入全部分组脑图；迷你树磁贴窗口不随启动恢复，清掉残留的钉选根。
fn load_all_boards(data_dir: &Path, store: &NoteStore) -> HashMap<String, board::Board> {
    let mut map = HashMap::new();
    let metas = store.list().unwrap_or_default();
    let mut keys: Vec<(String, Option<String>)> = vec![(String::new(), None)];
    for group in groups::load_groups(data_dir) {
        keys.push((group.id.clone(), Some(group.id)));
    }
    for (key, group) in keys {
        let valid: HashSet<String> = metas
            .iter()
            .filter(|meta| meta.group_id == group)
            .map(|meta| meta.id.clone())
            .collect();
        let mut board = board::sanitize_board(board::load_board_for(data_dir, &key), &valid);
        board.tree_tile.root_id = None;
        map.insert(key, board);
    }
    map
}

// ---------- 便签命令 ----------

#[tauri::command]
fn notes_list(state: State<AppState>) -> Result<Vec<NoteMeta>, AppError> {
    state.store()?.list()
}

#[tauri::command]
fn notes_get(state: State<AppState>, id: String) -> Result<Note, AppError> {
    state.store()?.get(&id)
}

#[tauri::command]
fn notes_create(
    app: AppHandle,
    state: State<AppState>,
    source: Option<String>,
    group_id: Option<String>,
) -> Result<Note, AppError> {
    let note = state.store()?.create_in_group(group_id.as_deref())?;
    emit_changed(&app, &note.id, "created", source.as_deref());
    Ok(note)
}

/// 把便签移动到另一分组（`group_id` 为 None 表示移出分组）：同步迁移脑图节点。
#[tauri::command]
fn notes_set_group(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    group_id: Option<String>,
    source: Option<String>,
) -> Result<NoteMeta, AppError> {
    let store = state.store()?;
    let prev_group = store.get(&id).ok().and_then(|note| note.group_id);
    let meta = store.set_note_group(&id, group_id.as_deref())?;
    let old_key = board_key(prev_group.as_deref());
    let new_key = board_key(group_id.as_deref());
    if old_key != new_key {
        let data_dir = state.current_data_dir()?;
        let old_valid = valid_ids_for(&store, prev_group.as_deref());
        let new_valid = valid_ids_for(&store, group_id.as_deref());
        let mut map = state
            .boards
            .lock()
            .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
        ensure_board(&mut map, &data_dir, &old_key, &old_valid);
        if let Some(old_board) = map.get_mut(&old_key) {
            if old_board.nodes.contains_key(&id) {
                board::remove_note_from_board(old_board, &id);
                let _ = board::save_board_for(&data_dir, &old_key, old_board);
            }
        }
        ensure_board(&mut map, &data_dir, &new_key, &new_valid);
        if let Some(new_board) = map.get_mut(&new_key) {
            if !new_board.nodes.contains_key(&id) {
                let (x, y) = board::default_position(&id);
                new_board.ensure_node(&id, x, y);
                let _ = board::save_board_for(&data_dir, &new_key, new_board);
            }
        }
        drop(map);
        let _ = app.emit("board-changed", "");
    }
    emit_changed(&app, &id, "saved", source.as_deref());
    Ok(meta)
}

#[tauri::command]
fn notes_save(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    patch: NotePatch,
    source: Option<String>,
    expected_updated_at: Option<i64>,
) -> Result<NoteMeta, AppError> {
    let meta = state
        .store()?
        .save_if_unchanged(&id, patch, expected_updated_at)?;
    emit_changed(&app, &id, "saved", source.as_deref());
    Ok(meta)
}

#[tauri::command]
fn notes_delete(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    source: Option<String>,
) -> Result<(), AppError> {
    state.store()?.delete(&id)?;
    desktop::close_tile_window(&app, &id);
    remove_note_from_board_and_emit(&app, &state, &id)?;
    emit_changed(&app, &id, "deleted", source.as_deref());
    Ok(())
}

// ---------- 回收站 ----------

#[tauri::command]
fn notes_trash_list(state: State<AppState>) -> Result<Vec<TrashItem>, AppError> {
    state.store()?.trash_list()
}

#[tauri::command]
fn notes_trash_restore(
    app: AppHandle,
    state: State<AppState>,
    trash_id: String,
) -> Result<NoteMeta, AppError> {
    let meta = state.store()?.trash_restore(&trash_id)?;
    emit_changed(&app, &meta.id, "created", None);
    Ok(meta)
}

#[tauri::command]
fn notes_trash_empty(state: State<AppState>) -> Result<(), AppError> {
    state.store()?.trash_empty()
}

/// 便签删除或合并后，从 board 里移除节点并落盘、广播。
fn remove_note_from_board_and_emit(
    app: &AppHandle,
    state: &State<AppState>,
    id: &str,
) -> Result<(), AppError> {
    let data_dir = state.current_data_dir()?;
    let changed = {
        let mut map = state
            .boards
            .lock()
            .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
        let mut changed = false;
        for (key, board) in map.iter_mut() {
            if board.nodes.contains_key(id) {
                board::remove_note_from_board(board, id);
                board::save_board_for(&data_dir, key, board)?;
                changed = true;
            }
        }
        changed
    };
    if changed {
        let _ = app.emit("board-changed", "");
    }
    Ok(())
}

/// 把 source 合并进 target：便签内容合并 + 脑图拓扑整理。
#[tauri::command]
fn notes_merge(
    app: AppHandle,
    state: State<AppState>,
    source_id: String,
    target_id: String,
    source: Option<String>,
) -> Result<NoteMeta, AppError> {
    let store = state.store()?;
    let source_group = store.get(&source_id).ok().and_then(|note| note.group_id);
    let target_group = store.get(&target_id).ok().and_then(|note| note.group_id);
    let meta = store.merge_notes(&source_id, &target_id)?;
    desktop::close_tile_window(&app, &source_id);
    {
        let data_dir = state.current_data_dir()?;
        let key = board_key(source_group.as_deref());
        let mut map = state
            .boards
            .lock()
            .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
        if let Some(board) = map.get_mut(&key) {
            if source_group == target_group {
                board::merge_nodes_in_board(board, &source_id, &target_id);
            } else {
                // 跨分组合并不迁移节点：源组脑图里只移除被合并掉的节点
                board::remove_note_from_board(board, &source_id);
            }
            let _ = board::save_board_for(&data_dir, &key, board);
        }
    }
    let _ = app.emit("board-changed", "");
    emit_changed(&app, &source_id, "deleted", source.as_deref());
    emit_changed(&app, &target_id, "saved", source.as_deref());
    Ok(meta)
}

#[tauri::command]
fn notes_data_dir(state: State<AppState>) -> Result<String, AppError> {
    Ok(state.current_data_dir()?.to_string_lossy().to_string())
}

/// 默认数据目录（设置里展示「恢复默认」时使用）。
#[tauri::command]
fn data_dir_default(state: State<AppState>) -> String {
    state.default_data_dir.to_string_lossy().to_string()
}

#[tauri::command]
fn notes_search(state: State<AppState>, query: String) -> Result<Vec<String>, AppError> {
    state.store()?.search(&query)
}

#[tauri::command]
fn notes_import_markdown(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    source: Option<String>,
) -> Result<Note, AppError> {
    let note = state.store()?.import_markdown(&PathBuf::from(path))?;
    emit_changed(&app, &note.id, "created", source.as_deref());
    Ok(note)
}

#[tauri::command]
fn notes_export_markdown(
    state: State<AppState>,
    id: String,
    dest_path: String,
) -> Result<(), AppError> {
    state
        .store()?
        .export_markdown(&id, &PathBuf::from(dest_path))
}

// ---------- 图片命令 ----------

/// 前端以 raw payload 直传图片字节（noteId / 扩展名走 headers），
/// 避免二进制经 JSON 序列化带来的内存与耗时开销。
#[tauri::command]
fn notes_save_image_bytes(
    request: tauri::ipc::Request<'_>,
    state: State<AppState>,
) -> Result<String, AppError> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(AppError::new("badPayload", "图片数据必须以二进制形式提交"));
    };
    let header = |name: &str| -> Result<String, AppError> {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| AppError::new("badPayload", format!("缺少请求头 {name}")))
    };
    let note_id = header("x-note-id")?;
    let ext = header("x-image-ext")?;
    state.store()?.save_image_bytes(&note_id, data, &ext)
}

/// 从本地文件路径拷贝图片（本地选图、拖入文件时使用）。
#[tauri::command]
fn notes_import_image(
    state: State<AppState>,
    note_id: String,
    source_path: String,
) -> Result<String, AppError> {
    state
        .store()?
        .import_image(&note_id, &PathBuf::from(source_path))
}

// ---------- 脑图 board 命令（按分组隔离：group 为 None 表示未分组） ----------

#[tauri::command]
fn board_get(state: State<AppState>, group: Option<String>) -> Result<board::Board, AppError> {
    let group = normalize_group_arg(group);
    let key = board_key(group.as_deref());
    let store = state.store()?;
    let valid = valid_ids_for(&store, group.as_deref());
    let data_dir = state.current_data_dir()?;
    let mut map = state
        .boards
        .lock()
        .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
    Ok(ensure_board(&mut map, &data_dir, &key, &valid))
}

/// 保存脑图拓扑。写入前用该分组的便签列表做一次 sanitize，避免悬空引用。
#[tauri::command]
fn board_save(
    app: AppHandle,
    state: State<AppState>,
    board: board::Board,
    group: Option<String>,
    source: Option<String>,
) -> Result<board::Board, AppError> {
    let group = normalize_group_arg(group);
    let key = board_key(group.as_deref());
    let store = state.store()?;
    let valid = valid_ids_for(&store, group.as_deref());
    let cleaned = board::sanitize_board(board, &valid);
    let data_dir = state.current_data_dir()?;
    board::save_board_for(&data_dir, &key, &cleaned)?;
    if let Ok(mut map) = state.boards.lock() {
        map.insert(key, cleaned.clone());
    }
    let _ = app.emit("board-changed", source.unwrap_or_default());
    Ok(cleaned)
}

/// 把某分组的脑图与该组便签现状对齐（清除悬空节点/连线、断开环）。
#[tauri::command]
fn board_sanitize(state: State<AppState>, group: Option<String>) -> Result<board::Board, AppError> {
    let group = normalize_group_arg(group);
    let key = board_key(group.as_deref());
    let store = state.store()?;
    let valid = valid_ids_for(&store, group.as_deref());
    let data_dir = state.current_data_dir()?;
    let mut map = state
        .boards
        .lock()
        .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
    let current = ensure_board(&mut map, &data_dir, &key, &valid);
    let cleaned = board::sanitize_board(current.clone(), &valid);
    if cleaned != current {
        board::save_board_for(&data_dir, &key, &cleaned)?;
        map.insert(key, cleaned.clone());
    }
    Ok(cleaned)
}

// ---------- 分组命令 ----------

#[tauri::command]
fn groups_list(state: State<AppState>) -> Result<Vec<groups::Group>, AppError> {
    Ok(groups::load_groups(&state.current_data_dir()?))
}

#[tauri::command]
fn groups_create(
    app: AppHandle,
    state: State<AppState>,
    name: String,
) -> Result<groups::Group, AppError> {
    let data_dir = state.current_data_dir()?;
    let mut list = groups::load_groups(&data_dir);
    let group = groups::new_group(&name)?;
    if list.iter().any(|existing| existing.name == group.name) {
        return Err(AppError::new("group", "已存在同名分组"));
    }
    list.push(group.clone());
    groups::save_groups(&data_dir, &list)?;
    let _ = app.emit("groups-changed", ());
    Ok(group)
}

#[tauri::command]
fn groups_rename(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    name: String,
) -> Result<groups::Group, AppError> {
    let data_dir = state.current_data_dir()?;
    let mut list = groups::load_groups(&data_dir);
    let name = groups::normalize_group_name(&name)?;
    if list
        .iter()
        .any(|existing| existing.id != id && existing.name == name)
    {
        return Err(AppError::new("group", "已存在同名分组"));
    }
    let Some(group) = list.iter_mut().find(|group| group.id == id) else {
        return Err(AppError::new("group", "分组不存在"));
    };
    group.name = name;
    let updated = group.clone();
    groups::save_groups(&data_dir, &list)?;
    let _ = app.emit("groups-changed", ());
    Ok(updated)
}

/// 删除分组：组内便签移到「未分组」，同时删除该分组脑图文件。
#[tauri::command]
fn groups_delete(app: AppHandle, state: State<AppState>, id: String) -> Result<(), AppError> {
    let data_dir = state.current_data_dir()?;
    let mut list = groups::load_groups(&data_dir);
    let before = list.len();
    list.retain(|group| group.id != id);
    if list.len() == before {
        return Ok(());
    }
    groups::save_groups(&data_dir, &list)?;
    let store = state.store()?;
    let moved_ids: Vec<String> = store
        .list()?
        .into_iter()
        .filter(|meta| meta.group_id.as_deref() == Some(id.as_str()))
        .map(|meta| meta.id)
        .collect();
    store.set_group_for_notes(&moved_ids, None)?;
    let _ = board::remove_board_for(&data_dir, &id);
    let root_was_here = {
        let mut map = state
            .boards
            .lock()
            .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
        map.remove(&id)
            .and_then(|board| board.tree_tile.root_id)
            .is_some()
    };
    if root_was_here {
        desktop::close_tree_tile(&app);
    }
    let _ = app.emit("groups-changed", ());
    let _ = app.emit("board-changed", "groups");
    for note_id in &moved_ids {
        emit_changed(&app, note_id, "saved", None);
    }
    Ok(())
}

// ---------- 设置命令 ----------

#[tauri::command]
fn settings_get(state: State<AppState>) -> Result<Settings, AppError> {
    state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| AppError::new("state", "设置状态锁失效"))
}

#[tauri::command]
async fn settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, AppError> {
    let current = state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| AppError::new("state", "设置状态锁失效"))?;

    // 先校验快捷键；注册失败时回滚，保证快捷键字段一致
    let mut next = settings.normalized();
    let shortcut_changed = next.shortcut != current.shortcut;
    if shortcut_changed {
        if let Err(err) = desktop::apply_shortcut(&app, &next.shortcut) {
            // 恢复旧快捷键
            let _ = desktop::apply_shortcut(&app, &current.shortcut);
            return Err(err);
        }
    }

    // 数据目录变更：先校验/迁移，成功后再落盘设置，失败则回滚快捷键
    let data_dir_changed = next.data_dir != current.data_dir;
    if data_dir_changed {
        // 迁移前让所有窗口（含磁贴、快捷便签）把未落盘内容保存完；有失败/超时就取消切换。
        if !flush_all_windows(&app).await {
            if shortcut_changed {
                let _ = desktop::apply_shortcut(&app, &current.shortcut);
            }
            return Err(AppError::new(
                "dataDir",
                "有窗口的内容未能保存，已取消切换数据目录，请稍后重试。",
            ));
        }
        if let Err(err) = switch_data_dir(&app, &state, &next.data_dir) {
            if shortcut_changed {
                let _ = desktop::apply_shortcut(&app, &current.shortcut);
            }
            return Err(err);
        }
    }

    match settings::save_settings(&state.default_data_dir, &next) {
        Ok(saved) => {
            next = saved;
            if let Ok(mut guard) = state.settings.lock() {
                *guard = next.clone();
            }
            let _ = app.emit("settings-changed", &next);
            if data_dir_changed {
                let dir = state.current_data_dir()?;
                let _ = app.emit("data-dir-changed", dir.to_string_lossy().to_string());
            }
            Ok(next)
        }
        Err(err) => {
            if shortcut_changed {
                let _ = desktop::apply_shortcut(&app, &current.shortcut);
            }
            if data_dir_changed {
                // 设置写入失败：切回原数据目录
                let _ = switch_data_dir(&app, &state, &current.data_dir);
            }
            Err(err)
        }
    }
}

/// 切换数据目录：`target` 为 None 表示使用默认目录。
/// 默认目录 → 新目录或新目录 → 默认目录时，会把当前数据复制过去（不删除源数据）。
fn switch_data_dir(
    app: &AppHandle,
    state: &AppState,
    target: &Option<String>,
) -> Result<(), AppError> {
    let default_dir = state.default_data_dir.clone();
    let current_dir = state.current_data_dir()?;
    let next_dir: PathBuf = match target {
        Some(path) => PathBuf::from(path),
        None => default_dir.clone(),
    };

    if next_dir != current_dir {
        if target.is_some() {
            // 自定义目录：提前探测可写，失败时给出明确提示
            std::fs::create_dir_all(&next_dir)?;
            let probe = next_dir.join(".sujian-write-test");
            std::fs::write(&probe, b"ok")
                .map_err(|err| AppError::new("dataDir", format!("该目录无法写入：{err}")))?;
            let _ = std::fs::remove_file(&probe);
        }
        store::migrate_data_dir(&current_dir, &next_dir)
            .map_err(|err| AppError::new("dataDir", format!("迁移数据失败：{}", err.message)))?;
    }

    // 只放开当前数据目录的 asset 读取权限
    let scope = app.asset_protocol_scope();
    let _ = scope.allow_directory(&next_dir, true);

    {
        let mut store = state
            .store
            .lock()
            .map_err(|_| AppError::new("state", "存储状态锁失效"))?;
        *store = NoteStore::new(&next_dir);
    }
    // 新目录里若有无法解析的便签文件，同样隔离到 corrupt/ 并记录，供前端提示
    if let Ok(guard) = state.store.lock() {
        let quarantined = guard.quarantine_corrupt();
        if let Ok(mut health) = state.health.lock() {
            health.corrupt_files = quarantined;
        }
    }
    // 切目录后重新载入该目录下的分组脑图（未分组 + 各组），并用新目录的便签列表对齐
    if app.get_webview_window("tile-tree").is_some() {
        desktop::close_tree_tile(app);
    }
    let reloaded = {
        let store = state
            .store
            .lock()
            .map_err(|_| AppError::new("state", "存储状态锁失效"))?;
        load_all_boards(&next_dir, &store)
    };
    if let Ok(mut guard) = state.boards.lock() {
        *guard = reloaded;
    }
    let _ = app.emit("groups-changed", ());
    {
        let mut dir = state
            .data_dir
            .lock()
            .map_err(|_| AppError::new("state", "数据目录状态锁失效"))?;
        *dir = next_dir;
    }
    let _ = app.emit("board-changed", "data-dir");
    Ok(())
}

// ---------- 窗口命令 ----------

// 在 Windows 上同步命令里创建 WebView2 窗口会阻塞主线程导致卡死，窗口创建/打开类命令一律 async。
#[tauri::command]
async fn open_tile_window(app: AppHandle, note_id: String) -> Result<(), AppError> {
    desktop::open_tile_window(&app, &note_id)
}

/// 从主窗口/脑图把便签拖出到桌面时调用：在鼠标所在屏幕位置创建磁贴窗口（x/y 为物理像素）。
#[tauri::command]
async fn open_tile_window_at(
    app: AppHandle,
    note_id: String,
    x: f64,
    y: f64,
) -> Result<(), AppError> {
    desktop::open_tile_window_at(&app, &note_id, x, y)
}

// ---------- 桌面迷你树磁贴命令 ----------

#[tauri::command]
async fn open_tree_tile(app: AppHandle, root_id: String) -> Result<(), AppError> {
    desktop::open_tree_tile(&app, &root_id)
}

#[tauri::command]
fn close_tree_tile(app: AppHandle) -> Result<(), AppError> {
    desktop::close_tree_tile(&app);
    Ok(())
}

/// 快捷便签/桌面磁贴里点「在脑图中打开」：显示主窗口并切到该便签所在分组的脑图、聚焦该便签。
#[tauri::command]
fn open_board_view(
    app: AppHandle,
    state: State<AppState>,
    note_id: Option<String>,
) -> Result<(), AppError> {
    desktop::show_main_window(&app);
    match note_id.as_deref().filter(|id| !id.is_empty()) {
        Some(note_id) => focus_note_in_board(app, state, note_id.to_string()),
        None => {
            let _ = app.emit("open-board", ());
            Ok(())
        }
    }
}

/// 迷你树磁贴里双击节点：显示主窗口并通知它切到该便签所在分组的脑图、聚焦该便签。
#[tauri::command]
fn focus_note_in_board(
    app: AppHandle,
    state: State<AppState>,
    note_id: String,
) -> Result<(), AppError> {
    desktop::show_main_window(&app);
    let group = state.note_group(&note_id);
    #[derive(Clone, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct FocusPayload {
        note_id: String,
        group: Option<String>,
    }
    let _ = app.emit("tree-tile-focus-note", FocusPayload { note_id, group });
    Ok(())
}

/// 迷你树磁贴折叠/展开节点：直接改 board 对应节点并广播（供磁贴写回，避免整 board 覆盖）。
#[tauri::command]
fn board_set_collapsed(
    app: AppHandle,
    state: State<AppState>,
    note_id: String,
    collapsed: bool,
    source: Option<String>,
) -> Result<(), AppError> {
    let data_dir = state.current_data_dir()?;
    let mut map = state
        .boards
        .lock()
        .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
    let mut changed_key: Option<String> = None;
    for (key, board) in map.iter_mut() {
        if let Some(node) = board.nodes.get_mut(&note_id) {
            node.collapsed = collapsed;
            board::save_board_for(&data_dir, key, board)?;
            changed_key = Some(key.clone());
            break;
        }
    }
    drop(map);
    if changed_key.is_some() {
        let _ = app.emit("board-changed", source.unwrap_or_default());
    }
    Ok(())
}

/// 迷你树磁贴当前展示的分组与脑图（没有钉选根时返回 None）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TreeTileState {
    group: Option<String>,
    board: board::Board,
}

#[tauri::command]
fn tree_tile_get(state: State<AppState>) -> Result<Option<TreeTileState>, AppError> {
    let map = state
        .boards
        .lock()
        .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
    let mut best: Option<TreeTileState> = None;
    for (key, board) in map.iter() {
        if board.tree_tile.root_id.is_some() {
            best = Some(TreeTileState {
                group: if key.is_empty() {
                    None
                } else {
                    Some(key.clone())
                },
                board: board.clone(),
            });
            break;
        }
    }
    Ok(best)
}

// ---------- 整库备份与恢复命令 ----------

/// 导出整库 zip 备份。先让所有窗口落盘，避免备份到未保存的最新内容。
#[tauri::command]
async fn backup_export(
    app: AppHandle,
    state: State<'_, AppState>,
    dest_path: String,
) -> Result<backup::BackupInfo, AppError> {
    if !flush_all_windows(&app).await {
        return Err(AppError::new(
            "backup",
            "有窗口的内容未能保存，已取消导出，请稍后重试。",
        ));
    }
    let data_dir = state.current_data_dir()?;
    let settings = state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| AppError::new("state", "设置状态锁失效"))?;
    let dest = PathBuf::from(dest_path);
    let version = env!("CARGO_PKG_VERSION").to_string();
    tauri::async_runtime::spawn_blocking(move || {
        backup::export_backup(&data_dir, &dest, &settings, &version)
    })
    .await
    .map_err(|err| AppError::new("backup", format!("导出任务失败：{err}")))?
}

/// 读取备份清单，供恢复前确认展示。
#[tauri::command]
fn backup_inspect(archive_path: String) -> Result<backup::BackupManifest, AppError> {
    backup::inspect_backup(&PathBuf::from(archive_path))
}

/// 数据目录下的备份文件夹（自动备份与恢复前快照都存放在这里）。
#[tauri::command]
fn backup_dir(state: State<AppState>) -> Result<String, AppError> {
    let dir = backup::backup_root(&state.current_data_dir()?);
    std::fs::create_dir_all(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

/// 从 zip 备份恢复整库：先落盘并校验解压，再把当前数据移入安全快照后整体换入。
#[tauri::command]
async fn backup_restore(
    app: AppHandle,
    state: State<'_, AppState>,
    archive_path: String,
) -> Result<backup::RestoreInfo, AppError> {
    if !flush_all_windows(&app).await {
        return Err(AppError::new(
            "backup",
            "有窗口的内容未能保存，已取消恢复，请稍后重试。",
        ));
    }
    let data_dir = state.current_data_dir()?;
    let archive = PathBuf::from(archive_path);
    let mut info =
        tauri::async_runtime::spawn_blocking(move || backup::restore_backup(&data_dir, &archive))
            .await
            .map_err(|err| AppError::new("backup", format!("恢复任务失败：{err}")))??;

    let data_dir = state.current_data_dir()?;
    let store = NoteStore::new(&data_dir);
    let quarantined = store.quarantine_corrupt();
    let boards = load_all_boards(&data_dir, &store);
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| AppError::new("state", "存储状态锁失效"))?;
        *guard = store;
    }
    if let Ok(mut guard) = state.boards.lock() {
        *guard = boards;
    }
    if let Ok(mut health) = state.health.lock() {
        health.corrupt_files = quarantined.clone();
    }
    info.quarantined = quarantined;

    // 应用备份里的设置（若有）：保留当前存储位置；快捷键注册失败则沿用当前快捷键
    let current_settings = state.settings.lock().map(|s| s.clone()).ok();
    if info.has_settings {
        if let Some(current) = current_settings {
            let mut restored = settings::load_settings(&data_dir);
            restored.data_dir = current.data_dir.clone();
            if restored.shortcut != current.shortcut
                && desktop::apply_shortcut(&app, &restored.shortcut).is_err()
            {
                let _ = desktop::apply_shortcut(&app, &current.shortcut);
                restored.shortcut = current.shortcut.clone();
            }
            match settings::save_settings(&state.default_data_dir, &restored) {
                Ok(saved) => {
                    if let Ok(mut guard) = state.settings.lock() {
                        *guard = saved.clone();
                    }
                    let _ = app.emit("settings-changed", &saved);
                }
                Err(err) => eprintln!("恢复备份后保存设置失败：{}", err.message),
            }
        }
    }

    if app.get_webview_window("tile-tree").is_some() {
        desktop::close_tree_tile(&app);
    }
    let _ = app.emit("groups-changed", ());
    let _ = app.emit("board-changed", "restore");
    // 与切换数据目录一致：主窗口重置并重新加载，快捷便签/磁贴关闭以免把旧便签写回
    let _ = app.emit("data-dir-changed", data_dir.to_string_lossy().to_string());
    Ok(info)
}

#[tauri::command]
fn quit_now(app: AppHandle) {
    app.exit(0);
}

fn emit_changed(app: &AppHandle, id: &str, kind: &str, source: Option<&str>) {
    let _ = app.emit(
        NOTES_CHANGED_EVENT,
        serde_json::json!({ "id": id, "kind": kind, "source": source.unwrap_or("") }),
    );
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            desktop::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        desktop::dispatch_toggle_quick(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let default_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|err| format!("无法确定应用数据目录：{err}"))?;
            std::fs::create_dir_all(&default_data_dir)?;
            let loaded_settings = settings::load_settings(&default_data_dir);

            // 自定义数据目录：不存在则创建；创建失败时退回默认目录，避免启动失败
            let data_dir = match loaded_settings.data_dir.clone() {
                Some(custom) => {
                    let path = PathBuf::from(&custom);
                    if std::fs::create_dir_all(&path).is_ok() {
                        path
                    } else {
                        eprintln!("自定义数据目录不可用，已回退到默认目录：{custom}");
                        default_data_dir.clone()
                    }
                }
                None => default_data_dir.clone(),
            };
            if data_dir != default_data_dir {
                // 首次使用自定义目录：把默认目录中已有数据复制过去（源数据保留）
                let _ = store::migrate_data_dir(&default_data_dir, &data_dir);
            }

            {
                // 只允许前端读取当前数据目录下的资源（图片），不放开其他路径
                let scope = app.asset_protocol_scope();
                let _ = scope.allow_directory(&default_data_dir, true);
                let _ = scope.allow_directory(&data_dir, true);
            }

            let store_for_board = NoteStore::new(&data_dir);
            let corrupt_files = store_for_board.quarantine_corrupt();
            // 启动时对齐一次全部分组脑图：清理文件里可能残留的悬空引用（不写盘，除非后续保存）
            let initial_boards = load_all_boards(&data_dir, &store_for_board);

            app.manage(AppState {
                default_data_dir,
                data_dir: Mutex::new(data_dir.clone()),
                store: Mutex::new(store_for_board),
                settings: Mutex::new(loaded_settings.clone()),
                tile_save_last: Mutex::new(HashMap::new()),
                boards: Mutex::new(initial_boards),
                health: Mutex::new(DataHealth { corrupt_files }),
                flushes: Mutex::new(HashMap::new()),
            });

            // 自动备份：后台线程执行，距上次自动备份超过 24 小时才生成，不阻塞启动
            if loaded_settings.auto_backup {
                let handle = app.handle().clone();
                let backup_data_dir = data_dir.clone();
                std::thread::spawn(move || {
                    let settings = handle
                        .state::<AppState>()
                        .settings
                        .lock()
                        .map(|s| s.clone())
                        .unwrap_or_default();
                    let _ = backup::run_auto_backup(
                        &backup_data_dir,
                        &settings,
                        env!("CARGO_PKG_VERSION"),
                    );
                });
            }

            desktop::setup(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            desktop::handle_window_event(window, event);
        })
        .invoke_handler(tauri::generate_handler![
            notes_list,
            notes_get,
            notes_create,
            notes_save,
            notes_delete,
            notes_merge,
            notes_set_group,
            groups_list,
            groups_create,
            groups_rename,
            groups_delete,
            board_get,
            board_save,
            board_sanitize,
            tree_tile_get,
            notes_data_dir,
            data_dir_default,
            notes_search,
            notes_import_markdown,
            notes_export_markdown,
            notes_save_image_bytes,
            notes_import_image,
            notes_trash_list,
            notes_trash_restore,
            notes_trash_empty,
            data_health,
            flush_ack,
            settings_get,
            settings_set,
            open_tile_window,
            open_tile_window_at,
            open_tree_tile,
            close_tree_tile,
            focus_note_in_board,
            open_board_view,
            board_set_collapsed,
            backup_export,
            backup_inspect,
            backup_restore,
            backup_dir,
            quit_now,
        ])
        .run(tauri::generate_context!())
        .expect("启动素笺失败");
}
