//! 内嵌浏览器：用 Tauri 子 Webview 承载网页。
//!
//! 为什么不用 `<iframe>`：目标站点只要返回 `X-Frame-Options`（Django 的默认值就是
//! `DENY`）或 `Content-Security-Policy: frame-ancestors`，浏览器就会直接拒绝渲染，
//! 表现为面板一片空白、`load` 事件永远不触发（前端只能一直转圈）。
//! 子 Webview 是独立的顶层浏览上下文，不受这两个响应头约束，
//! 也不存在 iframe 里第三方 Cookie / 存储被隔离导致登录态丢失的问题。
//!
//! 代价是它是原生视图，永远盖在 HTML 之上，所以：
//! - 切走 tab 或折叠面板时必须 `browser_close` 销毁，否则会浮在界面上；
//! - 打开设置等弹窗时要 `browser_set_visible(false)` 藏起来。
//!
//! ## 所有命令都必须是 `async`（重要）
//!
//! `Window::add_child` 内部是 `run_on_main_thread(..)` + `rx.recv()`：
//! 把创建任务投递给事件循环，然后**阻塞等待**主线程执行完。tauri-runtime-wry 的源码里
//! 直接写着这条约束：
//!
//! > Creates a webview by dispatching a message to the event loop.
//! > Note that this must be called from a separate thread, otherwise the channel will introduce a deadlock.
//!
//! 而默认的同步命令是「在调用线程上内联执行」的（`#[tauri::command] fn` →
//! `blocking_kind().block()` → `resolver.respond()`，见 tauri-macros 的 `body_blocking`），
//! 在 Windows 上就是主线程自己 —— 于是主线程等自己，永久死锁：
//! 视图建不出来（面板空白），窗口也停止派发输入事件（整个界面卡死）。
//!
//! Tauri 官方文档「多窗口」一节对此有明确要求：
//!
//! > 在 Tauri 命令中创建窗口时，确保命令函数为 `async`，以避免因 wry#583 问题而在 Windows 上发生死锁。
//!
//! 加上 `async` 后命令走 `async_runtime::spawn`，即在线程池上执行，主线程始终能被唤醒。

use crate::workspace;
use tauri::{
    webview::{PageLoadEvent, WebviewBuilder},
    Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, Window,
};

/// 导航开始：前端据此刷新地址栏并进入加载态
const NAVIGATED_EVENT: &str = "browser:navigated";
/// 页面加载完成：前端据此结束加载态
const LOADED_EVENT: &str = "browser:loaded";

/// 子 Webview 的 label 前缀，避免和主 Webview（main）重名
const LABEL_PREFIX: &str = "browser-";

fn parse(raw: &str) -> Result<Url, String> {
    Url::parse(raw.trim()).map_err(|error| format!("地址不合法：{error}"))
}

fn full_label(label: &str) -> String {
    format!("{LABEL_PREFIX}{label}")
}

/// 按 label 找子 Webview。它可能已经被销毁，所以返回 Option
fn find(window: &Window, label: &str) -> Option<Webview> {
    window
        .webviews()
        .into_iter()
        .find(|view| view.label() == label)
}

/// 把工作区内的文件转成浏览视图可以加载的 `file://` 地址。
///
/// 供「在浏览器中打开」这类快捷入口使用：路径先过一遍工作区沙箱
/// （拒绝绝对路径、越界 `..`、符号链接穿透），再用 `Url::from_file_path` 生成地址，
/// 由 Rust 统一处理 Windows 盘符、空格与中文的转义，比在前端拼字符串可靠。
///
/// 这条命令不触碰事件循环（不创建/销毁视图），所以保持同步即可。
#[tauri::command]
pub fn browser_file_url(workspace: String, path: String) -> Result<String, String> {
    let root = workspace::canonical_root(&workspace)?;
    let target = workspace::resolve(&root, &path)?;
    if !target.is_file() {
        return Err(format!("不是一个文件：{path}"));
    }
    Url::from_file_path(&target)
        .map(|url| url.to_string())
        .map_err(|_| format!("无法转换成文件地址：{}", target.display()))
}

/// 创建（或复用）面板里的浏览视图，并加载指定地址。
///
/// 坐标是相对窗口客户区的逻辑像素，与前端 `getBoundingClientRect()` 一致
/// （窗口是 `decorations: false`，客户区即整窗）。
#[tauri::command(async)]
pub fn browser_open(
    window: Window,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let url = parse(&url)?;
    let label = full_label(&label);

    // 已存在就复用：重新定位并导航。重复创建同名 Webview 会直接报错
    if let Some(view) = find(&window, &label) {
        let _ = view.set_position(LogicalPosition::new(x, y));
        let _ = view.set_size(LogicalSize::new(width, height));
        return view.navigate(url).map_err(|error| error.to_string());
    }

    let navigated_emitter = window.app_handle().clone();
    let loaded_emitter = window.app_handle().clone();
    let builder = WebviewBuilder::new(label.as_str(), WebviewUrl::External(url))
        .on_navigation(move |url| {
            // 返回 true 放行；顺便把地址回推给前端，重定向后地址栏也能跟上
            let _ = navigated_emitter.emit(NAVIGATED_EVENT, url.to_string());
            true
        })
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let _ = loaded_emitter.emit(LOADED_EVENT, ());
            }
        });

    window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
        .map_err(|error| format!("创建浏览视图失败：{error}"))?;
    Ok(())
}

/// 跟随面板宽度 / 窗口尺寸调整浏览视图的位置与大小
#[tauri::command(async)]
pub fn browser_set_bounds(
    window: Window,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = full_label(&label);
    // 视图还没建好或已被销毁时静默忽略，调用方不需要关心生命周期
    let Some(view) = find(&window, &label) else {
        return Ok(());
    };
    view.set_position(LogicalPosition::new(x, y))
        .map_err(|error| error.to_string())?;
    view.set_size(LogicalSize::new(width, height))
        .map_err(|error| error.to_string())
}

/// 后退 / 前进 / 刷新。
/// 原生接口只提供了 `navigate` 与 `reload`，前进后退交给页面自身的 history。
#[tauri::command(async)]
pub fn browser_action(window: Window, label: String, action: String) -> Result<(), String> {
    let label = full_label(&label);
    let Some(view) = find(&window, &label) else {
        return Err("浏览视图不存在".to_string());
    };
    match action.as_str() {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        other => return Err(format!("未知操作：{other}")),
    }
    .map_err(|error| error.to_string())
}

/// 显示 / 隐藏浏览视图。
/// 原生视图永远盖在 HTML 之上，弹窗打开时必须藏起来，否则会挡住弹窗。
#[tauri::command(async)]
pub fn browser_set_visible(window: Window, label: String, visible: bool) -> Result<(), String> {
    let label = full_label(&label);
    let Some(view) = find(&window, &label) else {
        return Ok(());
    };
    if visible {
        view.show()
    } else {
        view.hide()
    }
    .map_err(|error| error.to_string())
}

/// 销毁浏览视图。面板离开浏览器 tab、折叠或组件卸载时都要调用。
///
/// 万一 label 对不上（历史遗留、时序错乱），会把所有带前缀的子 Webview 一起清掉：
/// 漏掉一个，它就会作为不可见但可点击的原生层永久盖住右侧面板。
#[tauri::command(async)]
pub fn browser_close(window: Window, label: String) -> Result<(), String> {
    let label = full_label(&label);
    let views = window.webviews();
    let targets: Vec<Webview> = views
        .iter()
        .filter(|view| view.label() == label)
        .cloned()
        .collect();
    let targets = if targets.is_empty() {
        views
            .into_iter()
            .filter(|view| view.label().starts_with(LABEL_PREFIX))
            .collect()
    } else {
        targets
    };

    for view in targets {
        view.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}
