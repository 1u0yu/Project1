//! 素笺后端入口：状态管理、Tauri 命令、插件与事件。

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
    pub data_dir: PathBuf,
    pub store: NoteStore,
    pub settings: Mutex<Settings>,
    /// 磁贴窗口移动/缩放事件的节流时间戳：window label -> 上次保存时间
    pub tile_save_last: Mutex<HashMap<String, Instant>>,
}

// ---------- 便签命令 ----------

#[tauri::command]
fn notes_list(state: State<AppState>) -> Result<Vec<NoteMeta>, AppError> {
    state.store.list()
}

#[tauri::command]
fn notes_get(state: State<AppState>, id: String) -> Result<Note, AppError> {
    state.store.get(&id)
}

#[tauri::command]
fn notes_create(app: AppHandle, state: State<AppState>, source: Option<String>) -> Result<Note, AppError> {
    let note = state.store.create()?;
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
    let meta = state.store.save(&id, patch)?;
    emit_changed(&app, &id, "saved", source.as_deref());
    Ok(meta)
}

#[tauri::command]
fn notes_delete(app: AppHandle, state: State<AppState>, id: String, source: Option<String>) -> Result<(), AppError> {
    state.store.delete(&id)?;
    desktop::close_tile_window(&app, &id);
    emit_changed(&app, &id, "deleted", source.as_deref());
    Ok(())
}

#[tauri::command]
fn notes_data_dir(state: State<AppState>) -> String {
    state.data_dir.to_string_lossy().to_string()
}

#[tauri::command]
fn notes_search(state: State<AppState>, query: String) -> Result<Vec<String>, AppError> {
    state.store.search(&query)
}

#[tauri::command]
fn notes_import_markdown(app: AppHandle, state: State<AppState>, path: String, source: Option<String>) -> Result<Note, AppError> {
    let note = state.store.import_markdown(&PathBuf::from(path))?;
    emit_changed(&app, &note.id, "created", source.as_deref());
    Ok(note)
}

#[tauri::command]
fn notes_export_markdown(state: State<AppState>, id: String, dest_path: String) -> Result<(), AppError> {
    state.store.export_markdown(&id, &PathBuf::from(dest_path))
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
    state.store.save_image_bytes(&note_id, data, &ext)
}

/// 从本地文件路径拷贝图片（本地选图、拖入文件时使用）。
#[tauri::command]
fn notes_import_image(state: State<AppState>, note_id: String, source_path: String) -> Result<String, AppError> {
    state.store.import_image(&note_id, &PathBuf::from(source_path))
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
    match settings::save_settings(&state.data_dir, &next) {
        Ok(saved) => {
            next = saved;
            if let Ok(mut guard) = state.settings.lock() {
                *guard = next.clone();
            }
            let _ = app.emit("settings-changed", &next);
            Ok(next)
        }
        Err(err) => {
            if shortcut_changed {
                let _ = desktop::apply_shortcut(&app, &current.shortcut);
            }
            Err(err)
        }
    }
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
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|err| format!("无法确定应用数据目录：{err}"))?;
            std::fs::create_dir_all(&data_dir)?;
            let store = NoteStore::new(&data_dir);
            let loaded_settings = settings::load_settings(&data_dir);

            {
                // 只允许前端读取应用数据目录下的资源（图片），不放开其他路径
                let scope = app.asset_protocol_scope();
                let _ = scope.allow_directory(&data_dir, true);
            }

            app.manage(AppState {
                data_dir,
                store,
                settings: Mutex::new(loaded_settings),
                tile_save_last: Mutex::new(HashMap::new()),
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
            notes_data_dir,
            notes_search,
            notes_import_markdown,
            notes_export_markdown,
            notes_save_image_bytes,
            notes_import_image,
            settings_get,
            settings_set,
            open_tile_window,
            hide_quick_window,
            quit_now,
        ])
        .run(tauri::generate_context!())
        .expect("启动素笺失败");
}
