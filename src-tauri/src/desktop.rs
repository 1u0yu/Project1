//! 桌面集成：托盘、全局快捷键、主窗口/快捷便签/磁贴窗口的创建与控制。

use crate::board;
use crate::error::AppError;
use crate::settings::{self, TileBounds};
use crate::shortcut::{self, Key};
use crate::AppState;
use std::time::{Duration, Instant};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, WebviewUrl,
    WebviewWindowBuilder, Window, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

const MAIN_LABEL: &str = "main";
const QUICK_LABEL: &str = "quick";
const TILE_PREFIX: &str = "tile-";
/// 桌面迷你树磁贴：全局唯一的复用窗口（label 同时匹配 tile-* 权限）
const TREE_TILE_LABEL: &str = "tile-tree";
/// tiles.json 中记录迷你树磁贴位置大小的 key
const TREE_TILE_KEY: &str = "tree";
const TREE_TILE_DEFAULT_WIDTH: f64 = 280.0;
const TREE_TILE_DEFAULT_HEIGHT: f64 = 360.0;
const TREE_TILE_MIN_WIDTH: f64 = 200.0;
const TREE_TILE_MIN_HEIGHT: f64 = 160.0;
const TILE_DEFAULT_WIDTH: f64 = 300.0;
const TILE_DEFAULT_HEIGHT: f64 = 260.0;
const TILE_MIN_WIDTH: f64 = 200.0;
const TILE_MIN_HEIGHT: f64 = 150.0;

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    setup_tray(app)?;

    let shortcut_value = app
        .state::<AppState>()
        .settings
        .lock()
        .map(|s| s.shortcut.clone())
        .unwrap_or_default();
    if let Err(err) = apply_shortcut(app.handle(), &shortcut_value) {
        eprintln!("注册全局快捷键失败：{err}");
    }

    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(())
}

fn setup_tray(app: &App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "tray-show", "显示主窗口", true, None::<&str>)?;
    let quick_item = MenuItem::with_id(app, "tray-quick", "快捷便签", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quick_item, &separator, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("素笺")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-show" => show_main_window(app),
            "tray-quick" => dispatch_toggle_quick(app),
            "tray-quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 请求退出：先通知前端刷新未保存内容，再兜底退出。
pub fn request_quit(app: &AppHandle) {
    let _ = app.emit("flush-and-quit", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1200));
        handle.exit(0);
    });
}

pub fn dispatch_toggle_quick(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(err) = toggle_quick_window(&handle) {
            eprintln!("切换快捷便签窗口失败：{err}");
        }
    });
}

pub fn toggle_quick_window(app: &AppHandle) -> Result<(), AppError> {
    if let Some(window) = app.get_webview_window(QUICK_LABEL) {
        if window.is_visible().unwrap_or(false) {
            window.hide()?;
            let _ = app.emit("quick-window-hidden", ());
        } else {
            window.show()?;
            let _ = window.set_focus();
            let _ = app.emit("quick-window-shown", ());
        }
        return Ok(());
    }

    let window = WebviewWindowBuilder::new(app, QUICK_LABEL, WebviewUrl::App("index.html".into()))
        .title("快捷便签")
        .inner_size(360.0, 420.0)
        .min_inner_size(280.0, 240.0)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .shadow(false)
        .build()?;
    let _ = window.set_focus();
    Ok(())
}

pub fn hide_quick_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(QUICK_LABEL) {
        let _ = window.hide();
    }
}

pub fn open_tile_window(app: &AppHandle, note_id: &str) -> Result<(), AppError> {
    let label = format!("{TILE_PREFIX}{note_id}");
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }

    let data_dir = current_data_dir(app);
    let layout = settings::load_tile_layout(&data_dir);

    set_node_pinned(app, note_id, true);

    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("素笺 · 磁贴")
        .inner_size(TILE_DEFAULT_WIDTH, TILE_DEFAULT_HEIGHT)
        .min_inner_size(TILE_MIN_WIDTH, TILE_MIN_HEIGHT)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .shadow(false)
        .visible(false)
        .build()?;

    match layout.get(note_id) {
        Some(bounds) => {
            let _ = window.set_position(LogicalPosition::<f64>::new(bounds.x, bounds.y));
            let _ = window.set_size(LogicalSize::<f64>::new(
                bounds.width.max(TILE_MIN_WIDTH),
                bounds.height.max(TILE_MIN_HEIGHT),
            ));
        }
        None => {
            if let Some(position) = default_tile_position(app) {
                let _ = window.set_position(position);
            }
        }
    }
    window.show()?;
    let _ = window.set_focus();
    Ok(())
}

/// 没有保存过位置时，把磁贴放到主屏中间偏右上的位置。
fn default_tile_position(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
    let monitor = app.primary_monitor().ok()??;
    let size = monitor.size();
    let scale = monitor.scale_factor();
    let width = (TILE_DEFAULT_WIDTH * scale) as i32;
    let height = (TILE_DEFAULT_HEIGHT * scale) as i32;
    let origin = monitor.position();
    let x = origin.x + ((size.width as i32 - width) / 2).max(0);
    let y = origin.y + ((size.height as i32 - height) / 2).max(0);
    Some(PhysicalPosition::new(x, y))
}

pub fn close_tile_window(app: &AppHandle, note_id: &str) {
    if let Some(window) = app.get_webview_window(&format!("{TILE_PREFIX}{note_id}")) {
        let _ = window.close();
    }
    let data_dir = current_data_dir(app);
    let _ = settings::remove_tile_bounds(&data_dir, note_id);
    set_node_pinned(app, note_id, false);
    close_tree_tile_if_root(app, note_id);
}

/// 单便签磁贴开/关与 board 节点 pinned 状态双向同步。
fn set_node_pinned(app: &AppHandle, note_id: &str, pinned: bool) {
    let state = app.state::<AppState>();
    let Ok(data_dir) = state.current_data_dir() else {
        return;
    };
    let Ok(mut guard) = state.board.lock() else {
        return;
    };
    if !guard.has_node(note_id) {
        if !pinned {
            return;
        }
        let (x, y) = board::default_position(note_id);
        let node = guard.ensure_node(note_id, x, y);
        node.pinned = true;
    } else if let Some(node) = guard.nodes.get_mut(note_id) {
        if node.pinned == pinned {
            return;
        }
        node.pinned = pinned;
    }
    let _ = board::save_board(&data_dir, &guard);
    let _ = app.emit("board-changed", "desktop");
}

/// 若迷你树磁贴正钉着该便签，删除便签时一并关闭它。
fn close_tree_tile_if_root(app: &AppHandle, note_id: &str) {
    let state = app.state::<AppState>();
    let is_root = state
        .board
        .lock()
        .map(|board| board.tree_tile.root_id.as_deref() == Some(note_id))
        .unwrap_or(false);
    if is_root {
        close_tree_tile(app);
    }
}

/// 打开或复用唯一的桌面迷你树磁贴窗口，并把钉选根节点写入 board。
pub fn open_tree_tile(app: &AppHandle, root_id: &str) -> Result<(), AppError> {
    {
        let state = app.state::<AppState>();
        let data_dir = state.current_data_dir()?;
        let mut guard = state
            .board
            .lock()
            .map_err(|_| AppError::new("state", "脑图状态锁失效"))?;
        if !guard.has_node(root_id) {
            let (x, y) = board::default_position(root_id);
            guard.ensure_node(root_id, x, y);
        }
        guard.tree_tile.root_id = Some(root_id.to_string());
        board::save_board(&data_dir, &guard)?;
    }
    let _ = app.emit("board-changed", "desktop");

    if let Some(window) = app.get_webview_window(TREE_TILE_LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit_to(TREE_TILE_LABEL, "tree-tile-root-changed", root_id);
        return Ok(());
    }

    let data_dir = current_data_dir(app);
    let layout = settings::load_tile_layout(&data_dir);
    let window = WebviewWindowBuilder::new(app, TREE_TILE_LABEL, WebviewUrl::App("index.html".into()))
        .title("素笺 · 分支磁贴")
        .inner_size(TREE_TILE_DEFAULT_WIDTH, TREE_TILE_DEFAULT_HEIGHT)
        .min_inner_size(TREE_TILE_MIN_WIDTH, TREE_TILE_MIN_HEIGHT)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .shadow(false)
        .visible(false)
        .build()?;
    match layout.get(TREE_TILE_KEY) {
        Some(bounds) => {
            let _ = window.set_position(LogicalPosition::<f64>::new(bounds.x, bounds.y));
            let _ = window.set_size(LogicalSize::<f64>::new(
                bounds.width.max(TREE_TILE_MIN_WIDTH),
                bounds.height.max(TREE_TILE_MIN_HEIGHT),
            ));
        }
        None => {
            if let Some(position) = default_tile_position(app) {
                let _ = window.set_position(position);
            }
        }
    }
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// 关闭迷你树磁贴窗口并清空 board 里的钉选根节点。
pub fn close_tree_tile(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(TREE_TILE_LABEL) {
        let _ = window.close();
    }
    let state = app.state::<AppState>();
    let Ok(data_dir) = state.current_data_dir() else {
        return;
    };
    if let Ok(mut guard) = state.board.lock() {
        if guard.tree_tile.root_id.take().is_some() {
            let _ = board::save_board(&data_dir, &guard);
            let _ = app.emit("board-changed", "desktop");
        }
    }
    let _ = settings::remove_tile_bounds(&data_dir, TREE_TILE_KEY);
}

pub fn handle_window_event(window: &Window, event: &WindowEvent) {
    let label = window.label().to_string();
    let app = window.app_handle();

    match event {
        WindowEvent::CloseRequested { api, .. } if label == MAIN_LABEL => {
            let close_to_tray = app
                .state::<AppState>()
                .settings
                .lock()
                .map(|s| s.close_to_tray)
                .unwrap_or(true);
            // 无论隐藏到托盘还是退出，都先让前端把未落盘的编辑立即保存
            let _ = app.emit("flush-notes", ());
            api.prevent_close();
            if close_to_tray {
                let _ = window.hide();
            } else {
                request_quit(app);
            }
        }
        WindowEvent::CloseRequested { api, .. } if label == QUICK_LABEL => {
            // 快捷便签不真正关闭，隐藏后复用（下次呼出直接显示）。
            api.prevent_close();
            let _ = window.hide();
            let _ = app.emit("quick-window-hidden", ());
        }
        WindowEvent::CloseRequested { .. } if label == TREE_TILE_LABEL => {
            save_tile_bounds(window, &label);
            let state = app.state::<AppState>();
            if let Ok(data_dir) = state.current_data_dir() {
                if let Ok(mut guard) = state.board.lock() {
                    if guard.tree_tile.root_id.take().is_some() {
                        let _ = board::save_board(&data_dir, &guard);
                        let _ = app.emit("board-changed", "desktop");
                    }
                }
            }
        }
        WindowEvent::CloseRequested { .. } | WindowEvent::Moved(_) | WindowEvent::Resized(_)
            if label.starts_with(TILE_PREFIX) =>
        {
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                save_tile_bounds(window, &label);
                if let Some(note_id) = label.strip_prefix(TILE_PREFIX) {
                    if note_id != TREE_TILE_KEY {
                        set_node_pinned(app, note_id, false);
                    }
                }
            } else {
                save_tile_bounds_throttled(window, &label);
            }
        }
        _ => {}
    }
}

fn current_data_dir(app: &AppHandle) -> std::path::PathBuf {
    app.state::<AppState>()
        .data_dir
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

fn tile_bounds_of(window: &Window) -> Option<TileBounds> {
    let scale = window.scale_factor().ok()?;
    if scale <= 0.0 {
        return None;
    }
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(TileBounds {
        x: position.x as f64 / scale,
        y: position.y as f64 / scale,
        width: size.width as f64 / scale,
        height: size.height as f64 / scale,
    })
}

fn save_tile_bounds_throttled(window: &Window, label: &str) {
    let state = window.app_handle().state::<AppState>();
    let now = Instant::now();
    {
        let Ok(mut last) = state.tile_save_last.lock() else {
            return;
        };
        if let Some(previous) = last.get(label) {
            if now.duration_since(*previous) < Duration::from_millis(300) {
                return;
            }
        }
        last.insert(label.to_string(), now);
    }
    save_tile_bounds(window, label);
}

fn save_tile_bounds(window: &Window, label: &str) {
    // 迷你树磁贴 label 为 `tile-tree`，strip 后恰好就是 tiles.json 里的 "tree" 键
    let Some(note_id) = label.strip_prefix(TILE_PREFIX) else {
        return;
    };
    let Some(bounds) = tile_bounds_of(window) else {
        return;
    };
    let data_dir = current_data_dir(window.app_handle());
    let _ = settings::save_tile_bounds(&data_dir, note_id, bounds);
}

/// 重新注册全局快捷键（先注销旧的全部）。`value` 为空表示不注册。
pub fn apply_shortcut(app: &AppHandle, value: &str) -> Result<(), AppError> {
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let spec = shortcut::parse_shortcut(trimmed)
        .ok_or_else(|| AppError::new("shortcut", "快捷键格式无效，请使用如 Ctrl+Space 的写法"))?;
    let tauri_shortcut = to_tauri_shortcut(spec)
        .ok_or_else(|| AppError::new("shortcut", "快捷键包含不支持的按键"))?;
    manager
        .register(tauri_shortcut)
        .map_err(|err| AppError::new("shortcut", format!("快捷键注册失败（可能被其他程序占用）：{err}")))
}

fn to_tauri_shortcut(spec: shortcut::ShortcutSpec) -> Option<Shortcut> {
    let mut modifiers = Modifiers::empty();
    if spec.ctrl {
        modifiers |= Modifiers::CONTROL;
    }
    if spec.alt {
        modifiers |= Modifiers::ALT;
    }
    if spec.shift {
        modifiers |= Modifiers::SHIFT;
    }
    if spec.meta {
        modifiers |= Modifiers::META;
    }
    let code = key_to_code(spec.key)?;
    let mod_option = if modifiers.is_empty() {
        None
    } else {
        Some(modifiers)
    };
    Some(Shortcut::new(mod_option, code))
}

fn key_to_code(key: Key) -> Option<Code> {
    Some(match key {
        Key::Letter(c) => letter_code(c)?,
        Key::Digit(d) => match d {
            0 => Code::Digit0,
            1 => Code::Digit1,
            2 => Code::Digit2,
            3 => Code::Digit3,
            4 => Code::Digit4,
            5 => Code::Digit5,
            6 => Code::Digit6,
            7 => Code::Digit7,
            8 => Code::Digit8,
            9 => Code::Digit9,
            _ => return None,
        },
        Key::F(n) => match n {
            1 => Code::F1,
            2 => Code::F2,
            3 => Code::F3,
            4 => Code::F4,
            5 => Code::F5,
            6 => Code::F6,
            7 => Code::F7,
            8 => Code::F8,
            9 => Code::F9,
            10 => Code::F10,
            11 => Code::F11,
            12 => Code::F12,
            _ => return None,
        },
        Key::Space => Code::Space,
        Key::Tab => Code::Tab,
        Key::Enter => Code::Enter,
        Key::Escape => Code::Escape,
        Key::Backspace => Code::Backspace,
        Key::Delete => Code::Delete,
        Key::Home => Code::Home,
        Key::End => Code::End,
        Key::PageUp => Code::PageUp,
        Key::PageDown => Code::PageDown,
        Key::ArrowUp => Code::ArrowUp,
        Key::ArrowDown => Code::ArrowDown,
        Key::ArrowLeft => Code::ArrowLeft,
        Key::ArrowRight => Code::ArrowRight,
    })
}

fn letter_code(c: char) -> Option<Code> {
    Some(match c {
        'A' => Code::KeyA,
        'B' => Code::KeyB,
        'C' => Code::KeyC,
        'D' => Code::KeyD,
        'E' => Code::KeyE,
        'F' => Code::KeyF,
        'G' => Code::KeyG,
        'H' => Code::KeyH,
        'I' => Code::KeyI,
        'J' => Code::KeyJ,
        'K' => Code::KeyK,
        'L' => Code::KeyL,
        'M' => Code::KeyM,
        'N' => Code::KeyN,
        'O' => Code::KeyO,
        'P' => Code::KeyP,
        'Q' => Code::KeyQ,
        'R' => Code::KeyR,
        'S' => Code::KeyS,
        'T' => Code::KeyT,
        'U' => Code::KeyU,
        'V' => Code::KeyV,
        'W' => Code::KeyW,
        'X' => Code::KeyX,
        'Y' => Code::KeyY,
        'Z' => Code::KeyZ,
        _ => return None,
    })
}
