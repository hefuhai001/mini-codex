//! 文件系统工具：列目录、读文件、写文件、按片段替换。

use serde::Serialize;
use similar::{ChangeTag, TextDiff};

use super::{blocking, clamp, decode_bytes, short_line, MAX_OUTPUT_CHARS};
use crate::workspace::{self, DEFAULT_READ_LINES, MAX_READ_LINES};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadResult {
    pub path: String,
    pub content: String,
    pub offset: usize,
    pub total_lines: usize,
    pub truncated: bool,
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// create | modify
    pub kind: String,
    pub diff: String,
    pub added: usize,
    pub removed: usize,
    pub content: String,
}

/// 生成 unified diff，并统计增删行数
fn unified_diff(relative: &str, old: &str, new: &str) -> (String, usize, usize) {
    let diff = TextDiff::from_lines(old, new);
    let mut added = 0usize;
    let mut removed = 0usize;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added += 1,
            ChangeTag::Delete => removed += 1,
            ChangeTag::Equal => {}
        }
    }
    let text = diff
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{relative}"), &format!("b/{relative}"))
        .to_string();
    (text, added, removed)
}

pub(crate) fn list_dir_sync(workspace: &str, path: Option<&str>) -> Result<Vec<DirEntry>, String> {
    let root = workspace::canonical_root(workspace)?;
    let target = match path {
        Some(rel) => workspace::resolve(&root, rel)?,
        None => root.clone(),
    };

    if !target.is_dir() {
        return Err(format!(
            "{} 不是目录",
            workspace::to_relative(&root, &target)
        ));
    }

    let mut entries: Vec<DirEntry> = Vec::new();
    let reader = std::fs::read_dir(&target).map_err(|e| format!("读取目录失败：{e}"))?;

    for item in reader.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        let Ok(meta) = item.metadata() else { continue };
        if meta.is_dir() && workspace::is_ignored_dir(&name) {
            continue;
        }
        entries.push(DirEntry {
            name,
            path: workspace::to_relative(&root, &item.path()),
            kind: if meta.is_dir() { "dir" } else { "file" }.to_string(),
            size: if meta.is_dir() { 0 } else { meta.len() },
        });
    }

    entries.sort_by(|a, b| match (a.kind.as_str(), b.kind.as_str()) {
        ("dir", "file") => std::cmp::Ordering::Less,
        ("file", "dir") => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(entries)
}

pub(crate) fn read_file_sync(
    workspace: &str,
    path: &str,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<ReadResult, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;
    let relative = workspace::to_relative(&root, &full);

    let meta = std::fs::metadata(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    if meta.is_dir() {
        return Err(format!("{relative} 是目录，请改用 list_dir"));
    }

    let bytes = std::fs::read(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    if workspace::looks_binary(&bytes) {
        return Ok(ReadResult {
            path: relative,
            content: String::new(),
            offset: 0,
            total_lines: 0,
            truncated: false,
            binary: true,
        });
    }

    let text = decode_bytes(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let total = lines.len();

    let start = offset.unwrap_or(0).min(total);
    let count = limit
        .unwrap_or(DEFAULT_READ_LINES)
        .clamp(1, MAX_READ_LINES);
    let end = (start + count).min(total);

    let body = lines[start..end]
        .iter()
        .map(|line| short_line(line))
        .collect::<Vec<_>>()
        .join("\n");

    Ok(ReadResult {
        path: relative,
        content: clamp(&body, MAX_OUTPUT_CHARS),
        offset: start,
        total_lines: total,
        truncated: end < total,
        binary: false,
    })
}

pub(crate) fn write_file_sync(workspace: &str, path: &str, content: &str) -> Result<FileChange, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;

    if full.is_dir() {
        return Err("目标路径是一个目录".to_string());
    }

    let existed = full.exists();
    let old = if existed {
        std::fs::read_to_string(&full).unwrap_or_default()
    } else {
        String::new()
    };

    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{e}"))?;
    }
    std::fs::write(&full, content).map_err(|e| format!("写入失败：{e}"))?;

    let relative = workspace::to_relative(&root, &full);
    let (diff, added, removed) = unified_diff(&relative, &old, content);

    Ok(FileChange {
        path: relative,
        kind: if existed { "modify" } else { "create" }.to_string(),
        diff,
        added,
        removed,
        content: content.to_string(),
    })
}

pub(crate) fn edit_file_sync(
    workspace: &str,
    path: &str,
    old_string: &str,
    new_string: &str,
    replace_all: bool,
) -> Result<FileChange, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;

    if !full.exists() {
        return Err(format!("{path} 不存在，新建文件请用 write_file"));
    }
    if old_string.is_empty() {
        return Err("old_string 不能为空".to_string());
    }
    if old_string == new_string {
        return Err("old_string 与 new_string 完全相同，无需修改".to_string());
    }

    let old = std::fs::read_to_string(&full).map_err(|e| format!("读取失败：{e}"))?;
    let occurrences = old.matches(old_string).count();

    if occurrences == 0 {
        return Err(format!(
            "在 {path} 中没有找到 old_string，请先 read_file 确认原文（注意缩进和空格要完全一致）"
        ));
    }
    if occurrences > 1 && !replace_all {
        return Err(format!(
            "{path} 中匹配到 {occurrences} 处，请补充上下文让它唯一，或把 replace_all 设为 true"
        ));
    }

    let updated = if replace_all {
        old.replace(old_string, new_string)
    } else {
        old.replacen(old_string, new_string, 1)
    };

    std::fs::write(&full, &updated).map_err(|e| format!("写入失败：{e}"))?;

    let relative = workspace::to_relative(&root, &full);
    let (diff, added, removed) = unified_diff(&relative, &old, &updated);

    Ok(FileChange {
        path: relative,
        kind: "modify".to_string(),
        diff,
        added,
        removed,
        content: updated,
    })
}

/* --------------------------------------------------------------------- */
/* Tauri 命令                                                             */
/* --------------------------------------------------------------------- */

#[tauri::command]
pub async fn ws_list_dir(workspace: String, path: Option<String>) -> Result<Vec<DirEntry>, String> {
    blocking(move || list_dir_sync(&workspace, path.as_deref())).await
}

#[tauri::command]
pub async fn ws_read_file(
    workspace: String,
    path: String,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<ReadResult, String> {
    blocking(move || read_file_sync(&workspace, &path, offset, limit)).await
}

#[tauri::command]
pub async fn ws_write_file(
    workspace: String,
    path: String,
    content: String,
) -> Result<FileChange, String> {
    blocking(move || write_file_sync(&workspace, &path, &content)).await
}

#[tauri::command]
pub async fn ws_edit_file(
    workspace: String,
    path: String,
    old_string: String,
    new_string: String,
    replace_all: Option<bool>,
) -> Result<FileChange, String> {
    blocking(move || {
        edit_file_sync(
            &workspace,
            &path,
            &old_string,
            &new_string,
            replace_all.unwrap_or(false),
        )
    })
    .await
}
