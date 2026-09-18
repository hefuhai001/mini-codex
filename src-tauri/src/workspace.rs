use std::path::{Component, Path, PathBuf};

/// 单次读取的最大行数，防止把整个大文件塞进上下文
pub const MAX_READ_LINES: usize = 2000;
pub const DEFAULT_READ_LINES: usize = 800;

/// 遍历时默认跳过的目录，避免扫描依赖产物
pub const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vs",
];

/// 把工作区根目录规范化，并确认它真的存在
pub fn canonical_root(workspace: &str) -> Result<PathBuf, String> {
    let trimmed = workspace.trim();
    if trimmed.is_empty() {
        return Err("还没有选择工作空间，请先点击输入框下方的「选择工作空间」。".to_string());
    }
    let root = Path::new(trimmed)
        .canonicalize()
        .map_err(|e| format!("工作空间不可访问：{trimmed}（{e}）"))?;
    if !root.is_dir() {
        return Err(format!("工作空间不是一个目录：{}", root.display()));
    }
    Ok(root)
}

/// 把模型给的相对路径解析成工作区内的绝对路径。
///
/// 三道防线：
/// 1. 拒绝绝对路径
/// 2. 逐段归一化 `..`，越界直接报错（`.git` 相对路径拼接出问题也算）
/// 3. 对已存在的目标做 `canonicalize`，挡住符号链接穿透
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let raw = relative.trim();
    if raw.is_empty() {
        return Err("path 不能为空".to_string());
    }

    let candidate = Path::new(raw);
    if candidate.is_absolute() || raw.starts_with('/') || raw.starts_with('\\') {
        return Err("请使用相对于工作区根目录的路径，不要用绝对路径".to_string());
    }
    // Windows 盘符写法
    if raw.len() >= 2 && raw.as_bytes()[1] == b':' {
        return Err("请使用相对于工作区根目录的路径，不要用绝对路径".to_string());
    }

    let mut normalized = PathBuf::new();
    for component in candidate.components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return Err("路径越过了工作区根目录".to_string());
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("不支持的路径写法".to_string());
            }
        }
    }

    if normalized.as_os_str().is_empty() {
        return Ok(root.to_path_buf());
    }

    let full = root.join(&normalized);

    // 目标已存在：用真实路径再校验一次（符号链接可能指向工作区外）
    if let Ok(real) = full.canonicalize() {
        if !real.starts_with(root) {
            return Err("路径超出了工作区范围".to_string());
        }
        return Ok(real);
    }

    // 目标还不存在（新建文件）：校验最近的已存在祖先目录
    let mut ancestor = full.parent();
    while let Some(dir) = ancestor {
        if let Ok(real) = dir.canonicalize() {
            if !real.starts_with(root) {
                return Err("路径超出了工作区范围".to_string());
            }
            return Ok(full);
        }
        ancestor = dir.parent();
    }

    Err("无法解析该路径".to_string())
}

/// 转成给模型看的、相对工作区的写法（统一用正斜杠）
pub fn to_relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

pub fn is_ignored_dir(name: &str) -> bool {
    IGNORED_DIRS.iter().any(|dir| dir.eq_ignore_ascii_case(name))
}

/// 粗略判断是不是二进制内容（含 NUL 就当作二进制）
pub fn looks_binary(bytes: &[u8]) -> bool {
    let probe = &bytes[..bytes.len().min(8192)];
    probe.contains(&0)
}
