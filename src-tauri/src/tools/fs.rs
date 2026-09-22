//! 文件系统工具：列目录、读文件、写文件、按片段替换、图片预览。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use similar::{ChangeTag, TextDiff};

use super::{blocking, clamp, decode_bytes, short_line, MAX_OUTPUT_CHARS};
use crate::workspace::{self, DEFAULT_READ_LINES, MAX_READ_LINES};

/// 图片预览的体积上限。
/// 内容要以 base64 塞进 IPC 消息（体积膨胀约 1/3），超过就不如用系统浏览器看。
pub const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

/// 可编辑文档的字符上限。超过就退化成只读预览，避免把整文件塞进 IPC 与编辑器。
pub const MAX_EDIT_CHARS: usize = 400_000;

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub path: String,
    /// 完整文件内容。不可编辑时可能被截断（见 `truncated`）
    pub content: String,
    /// 是否允许编辑并保存：二进制与超大文件为 false
    pub editable: bool,
    /// 不可编辑的原因；可编辑时为空串
    pub reason: String,
    /// 内容是否被截断
    pub truncated: bool,
    /// 换行风格，`crlf` 或 `lf`。编辑器按它设置 lineSeparator，
    /// 保存时才能原样写回，不会把整个文件的行尾都改掉
    pub eol: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageResult {
    pub path: String,
    /// 直接塞给 `<img src>` 的 data URL
    pub data_url: String,
    pub mime: String,
    pub size: u64,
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

/// 取第一处换行的写法，作为整个文件的换行风格。
///
/// 编辑器内部统一按 `\n` 工作（CodeMirror 的 `doc.toString()` 恒定用 `\n` 拼行），
/// 前端拿这个值在保存时还原：`crlf` 就把所有换行改回 `\r\n`。
/// 所以这里只需要判断「这个文件属于哪种风格」，第一处换行是最可靠的信号。
fn detect_eol(text: &str) -> String {
    let bytes = text.as_bytes();
    let Some(index) = bytes.iter().position(|byte| *byte == b'\n') else {
        // 整个文件没有换行符，用哪个都一样
        return "lf".to_string();
    };
    if index > 0 && bytes[index - 1] == b'\r' {
        "crlf".to_string()
    } else {
        "lf".to_string()
    }
}

/// 读取用于编辑的完整文档。
///
/// 和 `read_file_sync` 的区别很关键：那个是给模型看的预览，会截断到固定行数、
/// 压掉超长行；拿它的结果去保存会把文件截短。编辑必须走这条完整读取。
pub(crate) fn read_document_sync(workspace: &str, path: &str) -> Result<Document, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;
    let relative = workspace::to_relative(&root, &full);

    let meta = std::fs::metadata(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    if meta.is_dir() {
        return Err(format!("{relative} 是目录"));
    }

    let bytes = std::fs::read(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    if workspace::looks_binary(&bytes) {
        return Ok(Document {
            path: relative,
            content: String::new(),
            editable: false,
            reason: "这是二进制文件，无法以文本方式编辑".to_string(),
            truncated: false,
            eol: "lf".to_string(),
        });
    }

    let text = decode_bytes(&bytes);
    let eol = detect_eol(&text);
    let chars = text.chars().count();

    if chars > MAX_EDIT_CHARS {
        return Ok(Document {
            path: relative,
            content: clamp(&text, MAX_EDIT_CHARS),
            editable: false,
            reason: format!("文件有 {chars} 个字符，超过 {MAX_EDIT_CHARS} 的编辑上限，只做只读预览"),
            truncated: true,
            eol,
        });
    }

    Ok(Document {
        path: relative,
        content: text,
        editable: true,
        reason: String::new(),
        truncated: false,
        eol,
    })
}

/// 能直接预览的图片格式 → MIME。
///
/// 只认栅格图：SVG 本质是 XML，在查看器里看源码比看图更有用，
/// 需要看效果时走「文件」面板的地球图标交给内置浏览器渲染。
///
/// 前端 `src/utils.ts` 的 `isImageFile()` 是本列表的镜像，改动要同步。
fn image_mime(path: &str) -> Option<&'static str> {
    let (_, ext) = path.rsplit_once('.')?;
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

fn human_size(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    let value = bytes as f64;
    if value >= MB {
        format!("{:.1} MB", value / MB)
    } else if value >= KB {
        format!("{:.1} KB", value / KB)
    } else {
        format!("{bytes} B")
    }
}

/// 把工作区里的图片读成 data URL，供右侧面板直接 `<img>` 预览。
pub(crate) fn read_image_sync(workspace: &str, path: &str) -> Result<ImageResult, String> {
    let root = workspace::canonical_root(workspace)?;
    let full = workspace::resolve(&root, path)?;
    let relative = workspace::to_relative(&root, &full);

    let Some(mime) = image_mime(&relative) else {
        return Err(format!("{relative} 不是可预览的图片格式"));
    };

    let meta = std::fs::metadata(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    if meta.is_dir() {
        return Err(format!("{relative} 是目录"));
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(format!(
            "{relative} 有 {}，超过 {} 的预览上限，可以用系统浏览器打开",
            human_size(meta.len()),
            human_size(MAX_IMAGE_BYTES)
        ));
    }

    let bytes = std::fs::read(&full).map_err(|e| format!("{relative} 读取失败：{e}"))?;
    Ok(ImageResult {
        path: relative,
        data_url: format!("data:{mime};base64,{}", STANDARD.encode(&bytes)),
        mime: mime.to_string(),
        size: meta.len(),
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
pub async fn ws_read_document(workspace: String, path: String) -> Result<Document, String> {
    blocking(move || read_document_sync(&workspace, &path)).await
}

#[tauri::command]
pub async fn ws_read_image(workspace: String, path: String) -> Result<ImageResult, String> {
    blocking(move || read_image_sync(&workspace, &path)).await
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_raster_image_extensions() {
        assert_eq!(image_mime("assets/logo.PNG"), Some("image/png"));
        assert_eq!(image_mime("shot.jpeg"), Some("image/jpeg"));
        assert_eq!(image_mime("shot.jpg"), Some("image/jpeg"));
        assert_eq!(image_mime("anim.webp"), Some("image/webp"));
        assert_eq!(image_mime("icon.ico"), Some("image/x-icon"));
        assert_eq!(image_mime("pic.avif"), Some("image/avif"));
    }

    #[test]
    fn leaves_non_raster_files_to_the_text_viewer() {
        // SVG 是 XML，查看器里看源码更有用，看效果走内置浏览器
        assert_eq!(image_mime("logo.svg"), None);
        assert_eq!(image_mime("main.rs"), None);
        // 没有扩展名，或者点号在目录名里
        assert_eq!(image_mime("Makefile"), None);
        assert_eq!(image_mime("some.dir/file"), None);
    }

    #[test]
    fn picks_line_ending_from_the_first_break() {
        assert_eq!(detect_eol("a\nb\n"), "lf");
        assert_eq!(detect_eol("a\r\nb\r\n"), "crlf");
        // 和 CodeMirror 的 detectLineBreak 一样看第一处换行，两边必须一致
        assert_eq!(detect_eol("a\r\nb\nc"), "crlf");
        assert_eq!(detect_eol("a\nb\r\nc"), "lf");
        // 没有换行符时取哪个都一样
        assert_eq!(detect_eol("single line"), "lf");
    }

    #[test]
    fn reads_the_whole_document_for_editing() {
        let dir = std::env::temp_dir().join(format!("mini-codex-doc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let body = "first\r\nsecond";
        std::fs::write(dir.join("a.txt"), body).unwrap();

        let doc = read_document_sync(dir.to_str().unwrap(), "a.txt").unwrap();
        assert!(doc.editable);
        assert_eq!(doc.eol, "crlf");
        // 编辑通道不能像 read_file 那样截断或压行，否则保存会把文件改短
        assert_eq!(doc.content, body);
        assert!(!doc.truncated);
        assert!(doc.reason.is_empty());

        // 二进制文件只读，并给出原因
        std::fs::write(dir.join("bin.dat"), [0u8, 1, 2]).unwrap();
        let binary = read_document_sync(dir.to_str().unwrap(), "bin.dat").unwrap();
        assert!(!binary.editable);
        assert!(!binary.reason.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wraps_image_bytes_as_data_url() {
        let dir = std::env::temp_dir().join(format!("mini-codex-img-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("dot.png"), [0x89u8, b'P', b'N', b'G']).unwrap();

        let result = read_image_sync(dir.to_str().unwrap(), "dot.png").unwrap();
        assert_eq!(result.path, "dot.png");
        assert_eq!(result.mime, "image/png");
        assert_eq!(result.size, 4);
        assert!(result.data_url.starts_with("data:image/png;base64,"));

        // 非图片格式要明确拒绝，而不是当作二进制塞回去
        std::fs::write(dir.join("notes.txt"), b"hi").unwrap();
        assert!(read_image_sync(dir.to_str().unwrap(), "notes.txt").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
