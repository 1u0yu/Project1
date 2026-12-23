//! 脑图拓扑索引 `board.json`：只记录节点在画布上的坐标、父子关系、折叠态、
//! 自由连线与磁贴钉选状态；便签正文与图片仍由 `store.rs` 的便签 JSON 保存。
//!
//! 本模块为纯文件/内存逻辑，不依赖 Tauri，可用 `cargo test` 直接测试。

use crate::error::AppError;
use crate::settings::write_json_atomic;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

pub const BOARD_FILE: &str = "board.json";
/// 分组脑图文件存放的子目录：`boards/<groupId>.json`；未分组仍为 `board.json`
pub const BOARDS_DIR: &str = "boards";

fn default_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

impl Default for Viewport {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardNode {
    /// 节点左上角的世界坐标
    pub x: f64,
    pub y: f64,
    /// 父节点 noteId；None 表示根节点
    #[serde(default)]
    pub parent_id: Option<String>,
    /// 折叠态：折叠后其后代在画布与迷你树中隐藏
    #[serde(default)]
    pub collapsed: bool,
    /// 是否以单便签磁贴形式钉在桌面
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoardEdge {
    pub id: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeTile {
    /// 桌面迷你树磁贴当前钉选的根节点 noteId
    #[serde(default)]
    pub root_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub viewport: Viewport,
    #[serde(default)]
    pub nodes: HashMap<String, BoardNode>,
    #[serde(default)]
    pub edges: Vec<BoardEdge>,
    #[serde(default)]
    pub tree_tile: TreeTile,
}

impl Default for Board {
    fn default() -> Self {
        Self {
            version: default_version(),
            viewport: Viewport::default(),
            nodes: HashMap::new(),
            edges: Vec::new(),
            tree_tile: TreeTile::default(),
        }
    }
}

impl Board {
    pub fn has_node(&self, note_id: &str) -> bool {
        self.nodes.contains_key(note_id)
    }

    /// 确保节点存在；不存在时以给定坐标创建为根节点。
    pub fn ensure_node(&mut self, note_id: &str, x: f64, y: f64) -> &mut BoardNode {
        self.nodes.entry(note_id.to_string()).or_insert(BoardNode {
            x,
            y,
            parent_id: None,
            collapsed: false,
            pinned: false,
        })
    }
}

/// 便签尚无画布坐标时的默认摆放位置：按 noteId 哈希落入 5 列 × 4 行网格，
/// 同一批便签的结果稳定可复现（前端 `defaultBoardPosition` 使用同一算法）。
pub fn default_position(note_id: &str) -> (f64, f64) {
    let mut hash: u32 = 2166136261;
    for byte in note_id.as_bytes() {
        hash ^= *byte as u32;
        hash = hash.wrapping_mul(16777619);
    }
    let col = f64::from(hash % 5);
    let row = f64::from((hash / 5) % 4);
    (80.0 + col * 280.0, 80.0 + row * 200.0)
}

/// 指定分组 key 的脑图文件路径：key 为空串表示未分组（`board.json`），
/// 否则为 `boards/<key>.json`（key 只保留字母数字、`-`、`_`）。
pub fn board_path_for(data_dir: &Path, key: &str) -> PathBuf {
    if key.is_empty() {
        data_dir.join(BOARD_FILE)
    } else {
        let safe: String = key
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(64)
            .collect();
        data_dir.join(BOARDS_DIR).join(format!("{safe}.json"))
    }
}

/// 读取未分组脑图；文件缺失或损坏时返回空板（不阻塞应用启动）。
#[cfg(test)]
pub fn load_board(data_dir: &Path) -> Board {
    load_board_for(data_dir, "")
}

pub fn load_board_for(data_dir: &Path, key: &str) -> Board {
    fs::read_to_string(board_path_for(data_dir, key))
        .ok()
        .and_then(|text| serde_json::from_str::<Board>(&text).ok())
        .map(normalize_board)
        .unwrap_or_default()
}

#[cfg(test)]
pub fn save_board(data_dir: &Path, board: &Board) -> Result<(), AppError> {
    save_board_for(data_dir, "", board)
}

pub fn save_board_for(data_dir: &Path, key: &str, board: &Board) -> Result<(), AppError> {
    let path = board_path_for(data_dir, key);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    write_json_atomic(&path, board)
}

/// 删除某个分组的脑图文件（删除分组时调用）。
pub fn remove_board_for(data_dir: &Path, key: &str) -> Result<(), AppError> {
    if key.is_empty() {
        return Ok(());
    }
    let path = board_path_for(data_dir, key);
    if path.exists() {
        fs::remove_file(path)?;
    }
    Ok(())
}

/// 基础规范化：坐标/缩放取合法值、去掉空连线等。
pub fn normalize_board(mut board: Board) -> Board {
    board.version = default_version();
    if !board.viewport.zoom.is_finite() {
        board.viewport.zoom = 1.0;
    }
    board.viewport.zoom = board.viewport.zoom.clamp(0.25, 2.0);
    if !board.viewport.x.is_finite() {
        board.viewport.x = 0.0;
    }
    if !board.viewport.y.is_finite() {
        board.viewport.y = 0.0;
    }
    for node in board.nodes.values_mut() {
        if !node.x.is_finite() {
            node.x = 0.0;
        }
        if !node.y.is_finite() {
            node.y = 0.0;
        }
        if node.parent_id.as_deref() == Some("") {
            node.parent_id = None;
        }
    }
    board
        .edges
        .retain(|edge| edge.from != edge.to && !edge.id.is_empty());
    board
}

/// 用现有便签集合校验 board：丢弃已不存在的节点/连线，清理悬空父节点并断开环。
pub fn sanitize_board(mut board: Board, valid_ids: &HashSet<String>) -> Board {
    board = normalize_board(board);
    board.nodes.retain(|id, _| valid_ids.contains(id));

    // 清理悬空 parentId
    let ids: Vec<String> = board.nodes.keys().cloned().collect();
    for id in &ids {
        let parent = board.nodes.get(id).and_then(|n| n.parent_id.clone());
        if let Some(parent) = parent {
            if parent == *id || !board.nodes.contains_key(&parent) {
                if let Some(node) = board.nodes.get_mut(id) {
                    node.parent_id = None;
                }
            }
        }
    }

    // 断开环：沿 parent 链上溯，遇到环就把当前节点的 parent 置空
    for id in &ids {
        let mut seen: HashSet<String> = HashSet::new();
        let mut cursor = Some(id.clone());
        while let Some(current) = cursor {
            if !seen.insert(current.clone()) {
                // 环：断开当前节点
                if let Some(node) = board.nodes.get_mut(&current) {
                    node.parent_id = None;
                }
                break;
            }
            cursor = board.nodes.get(&current).and_then(|n| n.parent_id.clone());
        }
    }

    // 清理悬空/自环/重复自由连线
    let mut seen_pairs: HashSet<(String, String)> = HashSet::new();
    board.edges.retain(|edge| {
        if edge.from == edge.to
            || !board.nodes.contains_key(&edge.from)
            || !board.nodes.contains_key(&edge.to)
        {
            return false;
        }
        let key = if edge.from < edge.to {
            (edge.from.clone(), edge.to.clone())
        } else {
            (edge.to.clone(), edge.from.clone())
        };
        seen_pairs.insert(key)
    });

    if let Some(root) = board.tree_tile.root_id.clone() {
        if !board.nodes.contains_key(&root) {
            board.tree_tile.root_id = None;
        }
    }
    board
}

/// 删除便签时同步清理 board：移除节点；其子节点变为根；移除相关连线；清理迷你树根。
pub fn remove_note_from_board(board: &mut Board, note_id: &str) {
    board.nodes.remove(note_id);
    for node in board.nodes.values_mut() {
        if node.parent_id.as_deref() == Some(note_id) {
            node.parent_id = None;
        }
    }
    board
        .edges
        .retain(|edge| edge.from != note_id && edge.to != note_id);
    if board.tree_tile.root_id.as_deref() == Some(note_id) {
        board.tree_tile.root_id = None;
    }
}

/// 把 child 挂到 new_parent 下是否会产生环（new_parent 是 child 自身或其后代）。
pub fn would_create_cycle(board: &Board, child: &str, new_parent: &str) -> bool {
    if child == new_parent {
        return true;
    }
    let mut seen: HashSet<&str> = HashSet::new();
    let mut cursor = Some(new_parent);
    while let Some(current) = cursor {
        if current == child {
            return true;
        }
        if !seen.insert(current) {
            return true;
        }
        cursor = board
            .nodes
            .get(current)
            .and_then(|node| node.parent_id.as_deref());
    }
    false
}

/// 卡片合并后整理拓扑：source 的子节点改挂到 target，相关自由连线改指向 target。
pub fn merge_nodes_in_board(board: &mut Board, source_id: &str, target_id: &str) {
    if source_id == target_id {
        return;
    }
    let source_pos = board.nodes.get(source_id).map(|n| (n.x, n.y));
    if !board.has_node(target_id) {
        if let Some((x, y)) = source_pos {
            board.ensure_node(target_id, x, y);
        }
    }
    let children: Vec<String> = board
        .nodes
        .iter()
        .filter(|(_, node)| node.parent_id.as_deref() == Some(source_id))
        .map(|(id, _)| id.clone())
        .collect();
    for child in children {
        if child == target_id {
            // target 原本是 source 的子节点：合并后变根
            if let Some(node) = board.nodes.get_mut(&child) {
                node.parent_id = None;
            }
            continue;
        }
        if !would_create_cycle(board, &child, target_id) {
            if let Some(node) = board.nodes.get_mut(&child) {
                node.parent_id = Some(target_id.to_string());
            }
        }
    }
    board.nodes.remove(source_id);
    for edge in board.edges.iter_mut() {
        if edge.from == source_id {
            edge.from = target_id.to_string();
        }
        if edge.to == source_id {
            edge.to = target_id.to_string();
        }
    }
    board.edges.retain(|edge| {
        edge.from != edge.to
            && board.nodes.contains_key(&edge.from)
            && board.nodes.contains_key(&edge.to)
    });
    // 去重
    let mut seen: HashSet<(String, String)> = HashSet::new();
    board.edges.retain(|edge| {
        let key = if edge.from < edge.to {
            (edge.from.clone(), edge.to.clone())
        } else {
            (edge.to.clone(), edge.from.clone())
        };
        seen.insert(key)
    });
    if board.tree_tile.root_id.as_deref() == Some(source_id) {
        board.tree_tile.root_id = Some(target_id.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(list: &[&str]) -> HashSet<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn node(parent: Option<&str>) -> BoardNode {
        BoardNode {
            x: 0.0,
            y: 0.0,
            parent_id: parent.map(str::to_string),
            collapsed: false,
            pinned: false,
        }
    }

    fn board_with_nodes(pairs: &[(&str, Option<&str>)]) -> Board {
        let mut board = Board::default();
        for (id, parent) in pairs {
            board.nodes.insert(id.to_string(), node(*parent));
        }
        board
    }

    #[test]
    fn load_missing_or_corrupt_returns_empty() {
        let dir = std::env::temp_dir().join(format!("sujian-board-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(load_board(&dir), Board::default());
        fs::write(dir.join(BOARD_FILE), "{not json").unwrap();
        assert_eq!(load_board(&dir), Board::default());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn round_trips_board_json() {
        let dir = std::env::temp_dir().join(format!("sujian-board-{}", uuid::Uuid::new_v4()));
        let mut board = board_with_nodes(&[("a", None), ("b", Some("a")), ("c", None)]);
        board.nodes.get_mut("a").unwrap().collapsed = true;
        board.nodes.get_mut("c").unwrap().pinned = true;
        board.edges.push(BoardEdge {
            id: "e1".into(),
            from: "a".into(),
            to: "c".into(),
        });
        board.tree_tile.root_id = Some("a".into());
        save_board(&dir, &board).unwrap();
        assert_eq!(load_board(&dir), board);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sanitize_drops_missing_nodes_edges_and_cycles() {
        let mut board = board_with_nodes(&[
            ("a", Some("b")),
            ("b", Some("a")),
            ("c", None),
            ("ghost", None),
        ]);
        board.edges = vec![
            BoardEdge {
                id: "e1".into(),
                from: "a".into(),
                to: "c".into(),
            },
            BoardEdge {
                id: "e2".into(),
                from: "a".into(),
                to: "c".into(),
            },
            BoardEdge {
                id: "e3".into(),
                from: "a".into(),
                to: "a".into(),
            },
            BoardEdge {
                id: "e4".into(),
                from: "a".into(),
                to: "ghost".into(),
            },
        ];
        board.tree_tile.root_id = Some("ghost".into());
        let clean = sanitize_board(board, &ids(&["a", "b", "c"]));
        assert!(!clean.nodes.contains_key("ghost"));
        assert_eq!(clean.edges.len(), 1);
        assert_eq!(clean.edges[0].from, "a");
        assert!(clean.tree_tile.root_id.is_none());
        // 至少有一个节点的 parent 被断开以消除环
        let a_parent = clean.nodes["a"].parent_id.clone();
        let b_parent = clean.nodes["b"].parent_id.clone();
        assert!(a_parent.is_none() || b_parent.is_none());
    }

    #[test]
    fn remove_note_reparents_children_and_cleans_edges() {
        let mut board = board_with_nodes(&[("a", None), ("b", Some("a")), ("c", Some("b"))]);
        board.edges.push(BoardEdge {
            id: "e1".into(),
            from: "b".into(),
            to: "c".into(),
        });
        board.tree_tile.root_id = Some("b".into());
        remove_note_from_board(&mut board, "b");
        assert!(!board.nodes.contains_key("b"));
        assert!(board.nodes["c"].parent_id.is_none());
        assert!(board.edges.is_empty());
        assert!(board.tree_tile.root_id.is_none());
    }

    #[test]
    fn cycle_detection() {
        let board =
            board_with_nodes(&[("a", None), ("b", Some("a")), ("c", Some("b")), ("d", None)]);
        assert!(would_create_cycle(&board, "a", "c")); // a 挂到后代 c 下：成环
        assert!(!would_create_cycle(&board, "c", "a"));
        assert!(would_create_cycle(&board, "a", "c"));
        assert!(would_create_cycle(&board, "a", "a"));
        assert!(!would_create_cycle(&board, "d", "a"));
        assert!(!would_create_cycle(&board, "a", "d"));
    }

    #[test]
    fn merge_reparents_children_and_rewrites_edges() {
        let mut board = board_with_nodes(&[
            ("a", None),
            ("s", Some("a")),
            ("c", Some("s")),
            ("d", None),
            ("t", None),
        ]);
        board.edges.push(BoardEdge {
            id: "e1".into(),
            from: "s".into(),
            to: "d".into(),
        });
        board.tree_tile.root_id = Some("s".into());
        merge_nodes_in_board(&mut board, "s", "t");
        assert!(!board.nodes.contains_key("s"));
        assert_eq!(board.nodes["c"].parent_id.as_deref(), Some("t"));
        assert_eq!(board.edges.len(), 1);
        assert_eq!(board.edges[0].from, "t");
        assert_eq!(board.edges[0].to, "d");
        assert_eq!(board.tree_tile.root_id.as_deref(), Some("t"));
    }

    #[test]
    fn merge_target_was_child_becomes_root() {
        let mut board = board_with_nodes(&[("s", None), ("t", Some("s"))]);
        merge_nodes_in_board(&mut board, "s", "t");
        assert!(board.nodes["t"].parent_id.is_none());
    }
}
