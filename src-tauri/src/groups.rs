//! 便签分组元数据 `groups.json`：分组只保存 id、名称与创建时间；
//! 便签归属记录在各自便签 JSON 的 `groupId` 字段，脑图拓扑按分组分别存于
//! `board.json`（未分组）与 `boards/<groupId>.json`。
//!
//! 本模块为纯文件逻辑，不依赖 Tauri，可用 `cargo test` 直接测试。

use crate::error::AppError;
use crate::settings::write_json_atomic;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const GROUPS_FILE: &str = "groups.json";

fn default_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub name: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GroupsFile {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    groups: Vec<Group>,
}

pub fn groups_path(data_dir: &Path) -> PathBuf {
    data_dir.join(GROUPS_FILE)
}

/// 读取分组列表；文件缺失或损坏时返回空列表（不阻塞启动）。
pub fn load_groups(data_dir: &Path) -> Vec<Group> {
    fs::read_to_string(groups_path(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str::<GroupsFile>(&text).ok())
        .map(|file| {
            let mut seen = std::collections::HashSet::new();
            file.groups
                .into_iter()
                .filter(|g| {
                    let id = g.id.trim();
                    let name = g.name.trim();
                    !id.is_empty() && !name.is_empty() && seen.insert(id.to_string())
                })
                .map(|mut g| {
                    g.id = g.id.trim().to_string();
                    g.name = g.name.trim().chars().take(40).collect();
                    g
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn save_groups(data_dir: &Path, groups: &[Group]) -> Result<(), AppError> {
    fs::create_dir_all(data_dir)?;
    let file = GroupsFile {
        version: default_version(),
        groups: groups.to_vec(),
    };
    write_json_atomic(&groups_path(data_dir), &file)
}

/// 规范化分组名称：去首尾空白、不能为空、最长 40 个字符。
pub fn normalize_group_name(raw: &str) -> Result<String, AppError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(AppError::new("group", "分组名称不能为空"));
    }
    if name.chars().count() > 40 {
        return Err(AppError::new("group", "分组名称不能超过 40 个字符"));
    }
    Ok(name.to_string())
}

pub fn new_group(name: &str) -> Result<Group, AppError> {
    let name = normalize_group_name(name)?;
    Ok(Group {
        id: Uuid::new_v4().to_string(),
        name,
        created_at: crate::store::now_ms(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sujian-groups-{tag}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn load_missing_or_corrupt_returns_empty() {
        let dir = temp_dir("missing");
        assert!(load_groups(&dir).is_empty());
        fs::write(dir.join(GROUPS_FILE), "{bad").unwrap();
        assert!(load_groups(&dir).is_empty());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn round_trips_groups() {
        let dir = temp_dir("roundtrip");
        let a = new_group("学习笔记").unwrap();
        let b = new_group("工作").unwrap();
        save_groups(&dir, &[a.clone(), b.clone()]).unwrap();
        assert_eq!(load_groups(&dir), vec![a, b]);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn normalizes_names_and_rejects_empty() {
        assert_eq!(normalize_group_name("  工作  ").unwrap(), "工作");
        assert!(normalize_group_name("   ").is_err());
        assert!(normalize_group_name(&"长".repeat(41)).is_err());
    }
}
