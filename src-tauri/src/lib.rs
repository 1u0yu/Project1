//! 素笺后端入口：状态管理、Tauri 命令、插件与事件。

mod board;
mod desktop;
mod error;
mod settings;
mod shortcut;
mod store;

use error::AppError;
use settings::Settings;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;
use store::{Note, NoteMeta, NotePatch, NoteStore};
use tauri::{AppHandle, Emitter, Manager, State};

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
    /// 脑图拓扑（board.json）的内存副本；桌面模式不读写也不加载正文
    pub board: Mutex<board::Board>,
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
fn notes_create(app: AppHandle, state: State<AppState>, source: Option<String>) -> Result<Note, AppError> {
    let note = state.store()?.create()?;
    emit_changed(&app, &note.id, "created", source.as_deref());
    Ok(note)
}

#[tauri::command]
fn notes_save(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    patch: NotePatch,
    source: Option<String>,
) -> Result<NoteMeta, AppError> {
    let meta = state.store()?.save(&id, patch)?;
    emit_changed(&app, &id, "saved", source.as_deref());
    Ok(meta)
}

#[tauri::command]
fn notes_delete(app: AppHandle, state: State<AppState>, id: String, source: Option<String>) -> Result<(), AppError> {
    state.store()?.delete(&id)?;
    desktop::close_tile_window(&app, &id);
    remove_note_from_board_and_emit(&app, &state, &id)?;
    emit_changed(&app, &id, "deleted", source.as_deref());
    Ok(())
}

/// 便签删除或合并后，从 board 里移除节点并落盘、广播。
fn remove_note_from_board_and_emit(app: &AppHandle, state: &State<AppState>, id: &str) -> Result<(), AppError> {
    let data_dir = state.current_data_dir()?;
    let changed = {
        let mut guard = state
            .board
            .lock()
            .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
        if guard.nodes.contains_key(id) {
            board::remove_note_from_board(&mut guard, id);
            board::save_board(&data_dir, &guard)?;
            true
        } else {
            false
        }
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
    let meta = state.store()?.merge_notes(&source_id, &target_id)?;
    desktop::close_tile_window(&app, &source_id);
    {
        let data_dir = state.current_data_dir()?;
        let mut guard = state
            .board
            .lock()
            .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
        board::merge_nodes_in_board(&mut guard, &source_id, &target_id);
        let _ = board::save_board(&data_dir, &guard);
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
fn notes_import_markdown(app: AppHandle, state: State<AppState>, path: String, source: Option<String>) -> Result<Note, AppError> {
    let note = state.store()?.import_markdown(&PathBuf::from(path))?;
    emit_changed(&app, &note.id, "created", source.as_deref());
    Ok(note)
}

#[tauri::command]
fn notes_export_markdown(state: State<AppState>, id: String, dest_path: String) -> Result<(), AppError> {
    state.store()?.export_markdown(&id, &PathBuf::from(dest_path))
}

// ---------- 图片命令 ----------

/// 前端以 raw payload 直传图片字节（noteId / 扩展名走 headers），
/// 避免二进制经 JSON 序列化带来的内存与耗时开销。
#[tauri::command]
fn notes_save_image_bytes(request: tauri::ipc::Request<'_>, state: State<AppState>) -> Result<String, AppError> {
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
fn notes_import_image(state: State<AppState>, note_id: String, source_path: String) -> Result<String, AppError> {
    state.store()?.import_image(&note_id, &PathBuf::from(source_path))
}

// ---------- 脑图 board 命令 ----------

#[tauri::command]
fn board_get(state: State<AppState>) -> Result<board::Board, AppError> {
    state
        .board
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| AppError::new("state", "脑图状态锁失效"))
}

/// 保存脑图拓扑。写入前用当前便签列表做一次 sanitize，避免悬空引用。
#[tauri::command]
fn board_save(app: AppHandle, state: State<AppState>, board: board::Board, source: Option<String>) -> Result<board::Board, AppError> {
    let store = state.store()?;
    let valid: std::collections::HashSet<String> = store
        .list()?
        .into_iter()
        .map(|meta| meta.id)
        .collect();
    let cleaned = board::sanitize_board(board, &valid);
    let data_dir = state.current_data_dir()?;
    board::save_board(&data_dir, &cleaned)?;
    if let Ok(mut guard) = state.board.lock() {
        *guard = cleaned.clone();
    }
    let _ = app.emit("board-changed", source.unwrap_or_default());
    Ok(cleaned)
}

/// 从指定便签开始把 board.json 与便签现状对齐（清除悬空节点/连线、断开环）。
#[tauri::command]
fn board_sanitize(state: State<AppState>) -> Result<board::Board, AppError> {
    let store = state.store()?;
    let valid: std::collections::HashSet<String> = store
        .list()?
        .into_iter()
        .map(|meta| meta.id)
        .collect();
    let data_dir = state.current_data_dir()?;
    let mut guard = state
        .board
        .lock()
        .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
    let cleaned = board::sanitize_board(guard.clone(), &valid);
    if cleaned != *guard {
        board::save_board(&data_dir, &cleaned)?;
        *guard = cleaned.clone();
    }
    Ok(cleaned)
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
fn settings_set(app: AppHandle, state: State<AppState>, settings: Settings) -> Result<Settings, AppError> {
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
fn switch_data_dir(app: &AppHandle, state: &AppState, target: &Option<String>) -> Result<(), AppError> {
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
    // 切目录后重新载入该目录下的 board.json，并用新目录的便签列表对齐一次
    let reloaded = board::load_board(&next_dir);
    let valid_ids: std::collections::HashSet<String> = state
        .store
        .lock()
        .ok()
        .and_then(|store| store.list().ok())
        .map(|list| list.into_iter().map(|m| m.id).collect())
        .unwrap_or_default();
    let reloaded = board::sanitize_board(reloaded, &valid_ids);
    if let Ok(mut guard) = state.board.lock() {
        *guard = reloaded;
    }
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

#[tauri::command]
fn open_tile_window(app: AppHandle, note_id: String) -> Result<(), AppError> {
    desktop::open_tile_window(&app, &note_id)
}

#[tauri::command]
fn hide_quick_window(app: AppHandle) -> Result<(), AppError> {
    desktop::hide_quick_window(&app);
    Ok(())
}

// ---------- 桌面迷你树磁贴命令 ----------

#[tauri::command]
fn open_tree_tile(app: AppHandle, root_id: String) -> Result<(), AppError> {
    desktop::open_tree_tile(&app, &root_id)
}

#[tauri::command]
fn close_tree_tile(app: AppHandle) -> Result<(), AppError> {
    desktop::close_tree_tile(&app);
    Ok(())
}

/// 迷你树磁贴里双击节点：显示主窗口并通知它切到脑图、聚焦该便签。
#[tauri::command]
fn focus_note_in_board(app: AppHandle, note_id: String) -> Result<(), AppError> {
    desktop::show_main_window(&app);
    let _ = app.emit("tree-tile-focus-note", note_id);
    Ok(())
}

/// 迷你树磁贴折叠/展开节点：直接改 board 对应节点并广播（供磁贴写回，避免整 board 覆盖）。
#[tauri::command]
fn board_set_collapsed(app: AppHandle, state: State<AppState>, note_id: String, collapsed: bool, source: Option<String>) -> Result<(), AppError> {
    let data_dir = state.current_data_dir()?;
    let mut guard = state
        .board
        .lock()
        .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
    if let Some(node) = guard.nodes.get_mut(&note_id) {
        node.collapsed = collapsed;
        board::save_board(&data_dir, &guard)?;
        let _ = app.emit("board-changed", source.unwrap_or_default());
    }
    Ok(())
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
            let initial_board = board::load_board(&data_dir);
            // 启动时对齐一次：清理文件里可能残留的悬空引用（不写盘，除非后续保存）
            let valid_ids: std::collections::HashSet<String> = store_for_board
                .list()
                .map(|list| list.into_iter().map(|m| m.id).collect())
                .unwrap_or_default();
            let initial_board = board::sanitize_board(initial_board, &valid_ids);

            app.manage(AppState {
                default_data_dir,
                data_dir: Mutex::new(data_dir.clone()),
                store: Mutex::new(store_for_board),
                settings: Mutex::new(loaded_settings),
                tile_save_last: Mutex::new(HashMap::new()),
                board: Mutex::new(initial_board),
            });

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
            board_get,
            board_save,
            board_sanitize,
            notes_data_dir,
            data_dir_default,
            notes_search,
            notes_import_markdown,
            notes_export_markdown,
            notes_save_image_bytes,
            notes_import_image,
            settings_get,
            settings_set,
            open_tile_window,
            hide_quick_window,
            open_tree_tile,
            close_tree_tile,
            focus_note_in_board,
            board_set_collapsed,
            quit_now,
        ])
        .run(tauri::generate_context!())
        .expect("启动素笺失败");
}
