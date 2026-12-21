//! 可靠落盘：同目录唯一临时文件 → 写入 → fsync → 原子替换。
//!
//! 便签、设置、脑图、分组、磁贴布局都通过这里写盘：
//! - 临时文件名带进程号与自增序号，多个线程/窗口同时写也不会互相覆盖临时文件；
//! - `sync_all` 确保数据真正到达磁盘后才执行 rename，断电不会留下半截文件；
//! - 任一步失败都会清理临时文件，原目标文件保持原样。

use crate::error::AppError;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 把 `bytes` 原子地写入 `path`（目标已存在时整体替换）。
pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new("io", format!("无效的目标路径：{}", path.display())))?;
    fs::create_dir_all(parent)?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::new("io", format!("无效的目标文件名：{}", path.display())))?;
    let tmp = parent.join(format!(
        ".{}.{}.{}.tmp",
        file_name,
        std::process::id(),
        TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));

    let result = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)?;
        Ok(())
    })();

    if result.is_err() {
        // 失败时清理临时文件；原目标文件未被 rename 触及。
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sujian-atomic-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writes_and_overwrites_without_leaving_tmp_files() {
        let dir = temp_dir("basic");
        let target = dir.join("a.json");
        write_bytes_atomic(&target, b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");
        write_bytes_atomic(&target, b"second-longer").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second-longer");
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "unexpected tmp files: {leftovers:?}");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn creates_missing_parent_directories() {
        let dir = temp_dir("parents");
        let target = dir.join("nested").join("deep").join("a.json");
        write_bytes_atomic(&target, b"x").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"x");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn concurrent_writers_never_produce_a_torn_file() {
        let dir = temp_dir("concurrent");
        let target = Arc::new(dir.join("shared.json"));
        let payloads = [
            r#"{"who":"a","padding":"aaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#,
            r#"{"who":"b","padding":"bbbbbbbbbbbbbbbbbbbbbbbbbbbb"}"#,
            r#"{"who":"c","padding":"cccccccccccccccccccccccccccc"}"#,
        ];
        let mut handles = Vec::new();
        for i in 0..24usize {
            let target = Arc::clone(&target);
            handles.push(thread::spawn(move || {
                for _ in 0..40 {
                    write_bytes_atomic(&target, payloads[i % payloads.len()].as_bytes()).unwrap();
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
        let text = fs::read_to_string(&*target).unwrap();
        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert!(value["who"].is_string());
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "unexpected tmp files: {leftovers:?}");
        fs::remove_dir_all(&dir).ok();
    }
}
