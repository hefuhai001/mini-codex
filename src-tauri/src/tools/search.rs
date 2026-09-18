//! 搜索工具：按 glob 找文件名、按子串找内容。

use glob::Pattern;
use serde::Serialize;
use walkdir::{DirEntry, WalkDir};

use super::{blocking, decode_bytes, short_line};
use crate::workspace;

/// 超过这个大小的文件不参与搜索
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepMatch {
    pub path: String,
    pub line: usize,
    pub text: String,
}

fn should_skip(entry: &DirEntry) -> bool {
    entry
        .file_name()
        .to_str()
        .map(workspace::is_ignored_dir)
        .unwrap_or(false)
}

pub(crate) fn search_files_sync(
    workspace: &str,
    pattern: &str,
    limit: usize,
) -> Result<Vec<String>, String> {
    let root = workspace::canonical_root(workspace)?;
    let matcher = Pattern::new(pattern).map_err(|e| format!("{pattern} 不是合法的 glob：{e}"))?;

    // 没有斜杠就当文件名匹配（`*.ts`），有斜杠才匹配相对路径（`src/**/*.ts`）
    let match_name_only = !pattern.contains('/');

    let mut found: Vec<String> = Vec::new();
    for entry in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !should_skip(e))
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let relative = workspace::to_relative(&root, entry.path());
        let hit = if match_name_only {
            entry
                .file_name()
                .to_str()
                .map(|name| matcher.matches(name))
                .unwrap_or(false)
        } else {
            matcher.matches(&relative)
        };

        if hit {
            found.push(relative);
            if found.len() >= limit {
                break;
            }
        }
    }

    found.sort();
    Ok(found)
}

pub(crate) fn grep_sync(
    workspace: &str,
    pattern: &str,
    path: Option<&str>,
    limit: usize,
) -> Result<Vec<GrepMatch>, String> {
    let root = workspace::canonical_root(workspace)?;
    let search_root = match path {
        Some(rel) => workspace::resolve(&root, rel)?,
        None => root.clone(),
    };

    let needle = pattern.to_lowercase();
    if needle.is_empty() {
        return Err("搜索内容不能为空".to_string());
    }

    let mut hits: Vec<GrepMatch> = Vec::new();
    let walker = if search_root.is_file() {
        WalkDir::new(&search_root).max_depth(0)
    } else {
        WalkDir::new(&search_root).follow_links(false)
    };

    for entry in walker
        .into_iter()
        .filter_entry(|e| !should_skip(e))
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else {
            continue;
        };
        if workspace::looks_binary(&bytes) {
            continue;
        }

        let relative = workspace::to_relative(&root, entry.path());
        let text = decode_bytes(&bytes);
        for (index, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                hits.push(GrepMatch {
                    path: relative.clone(),
                    line: index + 1,
                    text: short_line(line.trim()),
                });
                if hits.len() >= limit {
                    return Ok(hits);
                }
            }
        }
    }

    Ok(hits)
}

/* --------------------------------------------------------------------- */
/* Tauri 命令                                                             */
/* --------------------------------------------------------------------- */

#[tauri::command]
pub async fn ws_search_files(
    workspace: String,
    pattern: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    blocking(move || search_files_sync(&workspace, &pattern, limit.unwrap_or(200))).await
}

#[tauri::command]
pub async fn ws_grep(
    workspace: String,
    pattern: String,
    path: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<GrepMatch>, String> {
    blocking(move || grep_sync(&workspace, &pattern, path.as_deref(), limit.unwrap_or(200))).await
}
