//! 应用设置与磁贴窗口布局的持久化（纯文件逻辑，不依赖 Tauri）。

use crate::atomic::write_bytes_atomic;
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub const SETTINGS_FILE: &str = "settings.json";
pub const TILES_FILE: &str = "tiles.json";
pub const DEFAULT_SHORTCUT: &str = "Ctrl+Space";

fn default_theme() -> String {
    "system".into()
}

fn default_accent() -> String {
    "blue".into()
}

fn default_shortcut() -> String {
    DEFAULT_SHORTCUT.into()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// "system" | "light" | "dark"
    #[serde(default = "default_theme")]
    pub theme: String,
    /// 主题色（强调色）："blue" | "violet" | "teal" | "rose" | "amber" | "green"
    #[serde(default = "default_accent")]
    pub accent: String,
    /// 全局快捷键字符串，例如 "Ctrl+Space"；为空字符串表示不注册。
    #[serde(default = "default_shortcut")]
    pub shortcut: String,
    /// 主窗口点击关闭时是否最小化到托盘。
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    /// 自定义数据目录；None 或空字符串表示使用默认应用数据目录。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_dir: Option<String>,
    /// 启动时是否自动生成整库备份（距上次超过 24 小时才生成，保留最近 5 份）。
    #[serde(default = "default_true")]
    pub auto_backup: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            accent: default_accent(),
            shortcut: default_shortcut(),
            close_to_tray: true,
            data_dir: None,
            auto_backup: true,
        }
    }
}

impl Settings {
    pub fn normalized(self) -> Self {
        let theme = match self.theme.as_str() {
            "light" | "dark" | "system" => self.theme,
            _ => default_theme(),
        };
        let accent = match self.accent.as_str() {
            "blue" | "violet" | "teal" | "rose" | "amber" | "green" => self.accent,
            _ => default_accent(),
        };
        let data_dir = self
            .data_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        Self {
            theme,
            accent,
            shortcut: self.shortcut.trim().to_string(),
            close_to_tray: self.close_to_tray,
            data_dir,
            auto_backup: self.auto_backup,
        }
    }
}

fn read_json<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn load_settings(data_dir: &Path) -> Settings {
    read_json::<Settings>(&data_dir.join(SETTINGS_FILE)).normalized()
}

pub fn save_settings(data_dir: &Path, settings: &Settings) -> Result<Settings, AppError> {
    let settings = settings.clone().normalized();
    fs::create_dir_all(data_dir)?;
    write_json_atomic(&data_dir.join(SETTINGS_FILE), &settings)?;
    Ok(settings)
}

/// 写入临时文件后重命名，避免写到一半崩溃导致文件损坏。
pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(value)?;
    write_bytes_atomic(path, text.as_bytes())
}

/// 磁贴窗口的位置与大小（逻辑坐标，单位与前端 `outerPosition` / `innerSize` 一致）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct TileBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// note_id -> 磁贴窗口几何信息
pub type TileLayout = HashMap<String, TileBounds>;

pub fn load_tile_layout(data_dir: &Path) -> TileLayout {
    read_json::<TileLayout>(&data_dir.join(TILES_FILE))
}

pub fn save_tile_bounds(
    data_dir: &Path,
    note_id: &str,
    bounds: TileBounds,
) -> Result<(), AppError> {
    let mut layout = load_tile_layout(data_dir);
    layout.insert(note_id.to_string(), bounds);
    fs::create_dir_all(data_dir)?;
    write_json_atomic(&data_dir.join(TILES_FILE), &layout)
}

pub fn remove_tile_bounds(data_dir: &Path, note_id: &str) -> Result<(), AppError> {
    let mut layout = load_tile_layout(data_dir);
    if layout.remove(note_id).is_some() {
        fs::create_dir_all(data_dir)?;
        write_json_atomic(&data_dir.join(TILES_FILE), &layout)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sujian-test-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn defaults_when_missing() {
        let dir = temp_dir("settings-default");
        let settings = load_settings(&dir);
        assert_eq!(settings, Settings::default());
        assert_eq!(settings.theme, "system");
        assert_eq!(settings.accent, "blue");
        assert_eq!(settings.shortcut, "Ctrl+Space");
        assert!(settings.close_to_tray);
        assert!(settings.auto_backup);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn round_trips_and_normalizes() {
        let dir = temp_dir("settings-roundtrip");
        let saved = save_settings(
            &dir,
            &Settings {
                theme: "neon".into(),
                accent: "neon".into(),
                shortcut: "  Alt+Space ".into(),
                close_to_tray: false,
                data_dir: Some("  ".into()),
                auto_backup: false,
            },
        )
        .unwrap();
        assert_eq!(saved.theme, "system");
        assert_eq!(saved.accent, "blue");
        assert_eq!(saved.shortcut, "Alt+Space");
        assert!(!saved.close_to_tray);
        assert_eq!(saved.data_dir, None);
        assert!(!saved.auto_backup);
        assert_eq!(load_settings(&dir), saved);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn partial_file_uses_field_defaults() {
        let dir = temp_dir("settings-partial");
        fs::write(dir.join(SETTINGS_FILE), r#"{"theme":"dark"}"#).unwrap();
        let settings = load_settings(&dir);
        assert_eq!(settings.theme, "dark");
        assert_eq!(settings.accent, "blue");
        assert_eq!(settings.shortcut, "Ctrl+Space");
        assert!(settings.close_to_tray);
        assert!(settings.auto_backup);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn accent_accepts_all_presets_and_survives_reload() {
        let dir = temp_dir("settings-accent");
        for accent in ["blue", "violet", "teal", "rose", "amber", "green"] {
            let saved = save_settings(
                &dir,
                &Settings {
                    accent: accent.into(),
                    ..Settings::default()
                },
            )
            .unwrap();
            assert_eq!(saved.accent, accent);
            assert_eq!(load_settings(&dir).accent, accent);
        }
        // 旧版本 settings.json 没有 accent 字段：读出来应为新的默认主题色
        fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"theme":"light","shortcut":"Ctrl+Space","closeToTray":true}"#,
        )
        .unwrap();
        assert_eq!(load_settings(&dir).accent, "blue");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn tile_layout_round_trip() {
        let dir = temp_dir("tiles");
        let bounds = TileBounds {
            x: 10.0,
            y: 20.0,
            width: 300.0,
            height: 240.0,
        };
        save_tile_bounds(&dir, "n1", bounds).unwrap();
        assert_eq!(load_tile_layout(&dir).get("n1"), Some(&bounds));
        remove_tile_bounds(&dir, "n1").unwrap();
        assert!(load_tile_layout(&dir).is_empty());
        fs::remove_dir_all(dir).ok();
    }
}
