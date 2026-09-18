use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;
use tauri::{AppHandle, Manager};

/// 聊天记录文件名，与 settings.json 放在同一个应用数据目录下
const CHAT_STORE_FILE: &str = "conversations.json";

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法定位数据目录：{e}"))?;
    Ok(dir.join(CHAT_STORE_FILE))
}

async fn blocking<T, F>(task: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

/// 读取聊天记录。文件不存在返回 None，交由前端决定初始化成什么样。
///
/// 这里刻意用 `Value` 透传而不是定义结构体：聊天记录的结构由前端演进，
/// 在 Rust 侧再定义一份会让字段命名约定变成两处维护，
/// 之前 tool_calls / tool_call_id 的坑就是这么来的。
#[tauri::command]
pub async fn load_chat_store(app: AppHandle) -> Result<Option<Value>, String> {
    blocking(move || {
        let path = store_path(&app)?;
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&path).map_err(|e| format!("读取聊天记录失败：{e}"))?;
        if raw.trim().is_empty() {
            return Ok(None);
        }
        let value: Value =
            serde_json::from_str(&raw).map_err(|e| format!("聊天记录文件格式损坏：{e}"))?;
        Ok(Some(value))
    })
    .await
}

/// 原子写入 JSON：先写临时文件再替换。
///
/// 直接覆写的话，写到一半崩溃会同时丢掉新旧数据。
/// 失败时把临时文件清掉，避免在数据目录里留下难以排查的残留。
fn write_json_atomic(path: &Path, data: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败：{e}"))?;
    }

    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "store.json".to_string());
    let temp = path.with_file_name(format!("{file_name}.tmp"));

    let raw = serde_json::to_string(data).map_err(|e| format!("序列化失败：{e}"))?;

    if let Err(error) = fs::write(&temp, raw) {
        let _ = fs::remove_file(&temp);
        return Err(format!("写入聊天记录失败：{error}"));
    }
    if let Err(error) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(format!("保存聊天记录失败：{error}"));
    }

    Ok(())
}

/// 保存聊天记录
#[tauri::command]
pub async fn save_chat_store(app: AppHandle, data: Value) -> Result<(), String> {
    blocking(move || {
        let path = store_path(&app)?;
        write_json_atomic(&path, &data)
    })
    .await
}

#[tauri::command]
pub async fn clear_chat_store(app: AppHandle) -> Result<(), String> {
    blocking(move || {
        let path = store_path(&app)?;
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("删除聊天记录失败：{e}"))?;
        }
        Ok(())
    })
    .await
}

/// 返回聊天记录文件的绝对路径，方便用户在文件管理器里查看
#[tauri::command]
pub async fn chat_store_path(app: AppHandle) -> Result<String, String> {
    blocking(move || Ok(store_path(&app)?.to_string_lossy().to_string())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "codex-store-test-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 最关键的一条：第二次写入必须能覆盖已存在的文件。
    /// Windows 上 fs::rename 走 MoveFileExW + MOVEFILE_REPLACE_EXISTING，
    /// 一旦行为不符预期，用户的表现就是「聊天记录永远停在第一次」。
    #[test]
    fn replaces_existing_file() {
        let dir = temp_dir("replace");
        let path = dir.join("conversations.json");

        write_json_atomic(&path, &json!({ "v": 1 })).unwrap();
        write_json_atomic(&path, &json!({ "v": 2 })).unwrap();

        let raw = fs::read_to_string(&path).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&raw).unwrap(), json!({ "v": 2 }));

        // 临时文件不应该残留
        assert!(!dir.join("conversations.json.tmp").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn creates_missing_parent_directories() {
        let dir = temp_dir("nested");
        let path = dir.join("a").join("b").join("conversations.json");

        write_json_atomic(&path, &json!({ "ok": true })).unwrap();
        assert!(path.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
