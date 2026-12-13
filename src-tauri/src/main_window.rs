use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalSize, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_log::log;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

use crate::{
    auth::CodexOAuthState,
    error::{app_err, AppResult},
};

/// 位置与最大化交给窗口状态插件；尺寸自己存（见 WindowSize）。
pub const STATE_FLAGS: StateFlags = StateFlags::POSITION.union(StateFlags::MAXIMIZED);

/// 窗口尺寸按逻辑像素存档：插件存的是物理像素，换到缩放比更大的屏上恢复时，
/// 折算后的逻辑尺寸会低于配置的最小宽度，被系统夹回最小值——用户看到的就是
/// "窗口尺寸不记忆"。逻辑像素与缩放比无关，才是用户眼睛里的大小。
#[derive(Serialize, Deserialize)]
pub(crate) struct WindowSize {
    width: u32,
    height: u32,
}

impl WindowSize {
    fn from_physical(size: PhysicalSize<u32>, scale: f64) -> Option<Self> {
        if !scale.is_finite() || scale <= 0.0 {
            return None;
        }
        let width = (size.width as f64 / scale).round() as u32;
        let height = (size.height as f64 / scale).round() as u32;
        (width > 0 && height > 0).then_some(Self { width, height })
    }
}

/// 真实客户区尺寸（物理像素）。
/// Windows 上 winit 的 inner_size 是缓存值：set_size 之后要等 WM_SIZE 才刷新，
/// setup 阶段读到的还是旧值，不能用来校正窗口尺寸。这里直接问窗口管理器。
fn client_size_px(window: &WebviewWindow) -> Option<(u32, u32)> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::UI::WindowsAndMessaging::GetClientRect;

        let hwnd = window.hwnd().ok()?;
        let mut rect = RECT::default();
        // SAFETY: hwnd 是本窗口自己的句柄，rect 指向有效的栈内存
        unsafe { GetClientRect(hwnd, &mut rect) }.ok()?;
        Some((
            (rect.right - rect.left) as u32,
            (rect.bottom - rect.top) as u32,
        ))
    }
    #[cfg(not(windows))]
    {
        let size = window.inner_size().ok()?;
        Some((size.width, size.height))
    }
}

#[cfg(any(windows, test))]
/// 反推需要请求的逻辑尺寸，让真实客户区落到目标大小。
/// set_size 设的是外框，Windows 无边框窗口的真实客户区会差一截（隐形边框），
/// 按实测差值补回来即可，比例变化时同样成立。
fn corrected_size(saved: &WindowSize, scale: f64, client: (u32, u32)) -> Option<(u32, u32)> {
    let target = (saved.width as f64 * scale, saved.height as f64 * scale);
    let delta = (target.0 - client.0 as f64, target.1 - client.1 as f64);
    if delta.0.abs() < 1.0 && delta.1.abs() < 1.0 {
        return None;
    }
    Some((
        (saved.width as f64 + delta.0 / scale).round().max(1.0) as u32,
        (saved.height as f64 + delta.1 / scale).round().max(1.0) as u32,
    ))
}

fn window_size_path() -> Option<PathBuf> {
    crate::paths::app_paths()
        .ok()
        .map(|paths| paths.root.join("window.json"))
}

/// 退出/销毁前落一次当前尺寸（逻辑像素）。
fn persist_window_size(window: &WebviewWindow) {
    // 最大化、最小化和全屏时的客户区不能覆盖普通窗口尺寸。
    if window.is_maximized().unwrap_or(true)
        || window.is_minimized().unwrap_or(true)
        || window.is_fullscreen().unwrap_or(true)
    {
        return;
    }
    let Some(path) = window_size_path() else {
        log::warn!(
            "[app.window] outcome=failure failure_kind=internal msg=\"找不到窗口尺寸存档路径\""
        );
        return;
    };
    let (Some(client), Ok(scale)) = (client_size_px(window), window.scale_factor()) else {
        log::warn!("[app.window] outcome=failure failure_kind=internal msg=\"读取窗口尺寸失败\"");
        return;
    };
    let Some(saved) = WindowSize::from_physical(PhysicalSize::new(client.0, client.1), scale)
    else {
        log::warn!("[app.window] outcome=failure failure_kind=internal msg=\"窗口尺寸无效\"");
        return;
    };
    let payload = match serde_json::to_vec(&saved) {
        Ok(payload) => payload,
        Err(error) => {
            log::warn!("序列化窗口尺寸失败: {error}");
            return;
        }
    };
    if let Err(error) = crate::fsutil::atomic_write(&path, &payload) {
        log::warn!("保存窗口尺寸失败: {error}");
        return;
    }
    log::info!(
        "[app.window] outcome=success size={}x{} msg=\"已保存窗口尺寸\"",
        saved.width,
        saved.height
    );
}

pub(crate) fn read_window_size(path: &std::path::Path) -> Option<WindowSize> {
    let bytes = std::fs::read(path).ok()?;
    let saved: WindowSize = serde_json::from_slice(&bytes).ok()?;
    (saved.width > 0 && saved.height > 0).then_some(saved)
}

fn restore_window_size(window: &WebviewWindow, saved: WindowSize) {
    if window.is_maximized().unwrap_or(true) || window.is_fullscreen().unwrap_or(true) {
        return;
    }
    // 窗口不会小于配置的最小尺寸，存档比它小就按最小尺寸恢复，否则永远收敛不了。
    let min = window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label())
        .and_then(|config| match (config.min_width, config.min_height) {
            (Some(width), Some(height)) => Some((width as u32, height as u32)),
            _ => None,
        })
        .unwrap_or((0, 0));
    let saved = WindowSize {
        width: saved.width.max(min.0),
        height: saved.height.max(min.1),
    };
    #[cfg(not(windows))]
    if let Err(error) = window.set_size(LogicalSize::new(saved.width, saved.height)) {
        log::warn!("恢复窗口尺寸失败: {error}");
    }
    #[cfg(windows)]
    restore_windows_client_size(window, saved);
}

#[cfg(windows)]
fn restore_windows_client_size(window: &WebviewWindow, saved: WindowSize) {
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    if !scale.is_finite() || scale <= 0.0 {
        return;
    }
    // 目标：真实客户区等于存档尺寸。Windows 第一次 set_size 时边框缓存还是旧的，
    // 客户区会差一截；同一个值再设一次就准了，仍不准则按实测差值反推。
    let mut request = (saved.width, saved.height);
    for attempt in 0..3 {
        if let Err(error) = window.set_size(LogicalSize::new(request.0, request.1)) {
            log::warn!("恢复窗口尺寸失败: {error}");
            return;
        }
        let Some(client) = client_size_px(window) else {
            return;
        };
        let Some(next) = corrected_size(&saved, scale, client) else {
            log::info!(
                "[app.window] outcome=success size={}x{} client={}x{} msg=\"已恢复窗口尺寸\"",
                saved.width,
                saved.height,
                (client.0 as f64 / scale).round(),
                (client.1 as f64 / scale).round()
            );
            return;
        };
        if attempt == 0 {
            continue;
        }
        request = next;
    }
    log::warn!("恢复窗口尺寸未收敛");
}

/// 进程退出时由 lib.rs 调用：此时窗口还在，尺寸才拿得到。
pub fn save_window_size(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        persist_window_size(&window);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Destination {
    Main,
    Settings,
    Accounts,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Phase {
    #[default]
    Starting,
    Ready,
    Destroying,
    TrayOnly,
    Rebuilding,
}

#[derive(Default)]
struct Lifecycle {
    phase: Phase,
    destination: Option<Destination>,
}

#[derive(Default)]
pub struct MainWindow(Mutex<Lifecycle>);

impl Lifecycle {
    fn queue(&mut self, destination: Destination) {
        // 连点「打开主界面」不能盖掉等着交付的设置或账号请求。
        if destination != Destination::Main || self.destination.is_none() {
            self.destination = Some(destination);
        }
    }

    fn finish_destruction(&mut self) -> Option<Phase> {
        if self.phase != Phase::Destroying {
            return None;
        }
        self.phase = if self.destination.is_some() {
            Phase::Rebuilding
        } else {
            Phase::TrayOnly
        };
        Some(self.phase)
    }

    fn finish_startup(&mut self) -> Option<(bool, Option<Destination>)> {
        if !matches!(self.phase, Phase::Starting | Phase::Rebuilding) {
            return None;
        }
        let rebuilding = self.phase == Phase::Rebuilding;
        self.phase = Phase::Ready;
        Some((rebuilding, self.destination.take()))
    }

    fn take_destination(&mut self) -> Option<Destination> {
        if matches!(self.phase, Phase::Starting | Phase::Rebuilding) {
            self.destination.take()
        } else {
            None
        }
    }
}

impl MainWindow {
    pub fn keep_alive(&self) -> bool {
        matches!(
            self.0.lock().unwrap().phase,
            Phase::Destroying | Phase::TrayOnly | Phase::Rebuilding
        )
    }

    pub fn allow_close(&self) {
        let mut state = self.0.lock().unwrap();
        if !matches!(state.phase, Phase::Destroying) {
            state.phase = Phase::Ready;
            state.destination = None;
        }
    }
}

pub fn set_dock_visibility(app: &AppHandle, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        let policy = if visible {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        if let Err(error) = app.set_activation_policy(policy) {
            log::warn!("设置 Dock 可见性失败: {error}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, visible);
}

/// 与 style.css 中的 --app-bg 一致，覆盖 WebView 首次合成前露出的原生底色。
pub fn background_color(dark: bool) -> tauri::window::Color {
    if dark {
        tauri::window::Color(0x1a, 0x1d, 0x1f, 255)
    } else {
        tauri::window::Color(0xf7, 0xf7, 0xf9, 255)
    }
}

pub(crate) fn prepare(window: &WebviewWindow, saved: Option<WindowSize>) {
    if let Some(size) = saved {
        restore_window_size(window, size);
    }
    prepare_icon(window);
    crate::high_refresh::unlock(window);
}

fn prepare_icon(_window: &WebviewWindow) {
    #[cfg(windows)]
    {
        let icon = tauri::image::Image::from_bytes(crate::tray::ICON).expect("窗口图标解码失败");
        if let Err(error) = _window.set_icon(icon) {
            log::warn!("设置窗口图标失败: {error}");
        }
    }
}

pub fn take_destination(app: &AppHandle) -> Option<Destination> {
    app.state::<MainWindow>()
        .0
        .lock()
        .unwrap()
        .take_destination()
}

fn present(app: &AppHandle, destination: Option<Destination>) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    set_dock_visibility(app, true);
    if let Err(error) = window.show() {
        log::warn!("显示主窗口失败: {error}");
        return false;
    }
    if let Err(error) = window.unminimize().and_then(|()| window.set_focus()) {
        log::warn!("恢复主窗口焦点失败: {error}");
    }
    if let Some(page @ (Destination::Settings | Destination::Accounts)) = destination {
        let _ = window.emit_to("main", "tray-open-page", page);
    }
    true
}

pub fn ready(app: &AppHandle, show: bool) -> bool {
    let completed = app.state::<MainWindow>().0.lock().unwrap().finish_startup();
    let Some((rebuilding, destination)) = completed else {
        return false;
    };
    let destination = destination.or(rebuilding.then_some(Destination::Main));
    let shown = (show || destination.is_some()) && present(app, destination);
    if rebuilding {
        crate::tray::set_lightweight_checked(app, false);
        if shown {
            log::info!("[app.lightweight] outcome=success action=restore");
        }
    }
    shown
}

pub fn open(app: &AppHandle, destination: Destination) {
    let main = app.state::<MainWindow>();
    let mut state = main.0.lock().unwrap();
    match state.phase {
        Phase::Ready => {
            drop(state);
            present(app, Some(destination));
        }
        Phase::TrayOnly => {
            state.queue(destination);
            state.phase = Phase::Rebuilding;
            drop(state);
            rebuild(app);
        }
        Phase::Starting | Phase::Destroying | Phase::Rebuilding => state.queue(destination),
    }
}

fn rebuild(app: &AppHandle) {
    let app = app.clone();
    // WebView2 创建必须从异步任务发起，不能在 Windows 托盘事件回调里同步构建。
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| -> AppResult<()> {
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|config| config.label == "main")
                .ok_or_else(|| app_err!("主窗口配置缺失"))?;
            let saved = window_size_path().as_deref().and_then(read_window_size);
            let window = WebviewWindowBuilder::from_config(&app, config)
                .and_then(|builder| builder.build())
                .map_err(|error| app_err!("重建主窗口失败: {error}"))?;
            prepare(&window, saved);
            Ok(())
        })();
        if let Err(error) = result {
            app.state::<MainWindow>().0.lock().unwrap().phase = Phase::TrayOnly;
            crate::tray::show_error(&app, &error.to_string());
        }
    });
}

pub fn toggle_lightweight(app: &AppHandle) {
    let main = app.state::<MainWindow>();
    let state = main.0.lock().unwrap();
    let phase = state.phase;
    drop(state);
    crate::tray::set_lightweight_checked(app, matches!(phase, Phase::TrayOnly | Phase::Rebuilding));

    if phase == Phase::TrayOnly {
        open(app, Destination::Main);
    } else if phase == Phase::Ready {
        release(app);
    }
}

fn release(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let main = app.state::<MainWindow>();
    let mut state = main.0.lock().unwrap();
    if !matches!(state.phase, Phase::Ready) {
        return;
    }
    state.phase = Phase::Destroying;
    drop(state);

    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = app.save_window_state(STATE_FLAGS) {
            log::warn!("保存主窗口状态失败: {error}");
        }
        persist_window_size(&window);
        if let Err(error) = window.destroy() {
            let main = app.state::<MainWindow>();
            let mut state = main.0.lock().unwrap();
            state.phase = Phase::Ready;
            let destination = state.destination.take();
            drop(state);
            if let Some(destination) = destination {
                open(&app, destination);
            }
            crate::tray::show_error(&app, &error.to_string());
        }
    });
}

pub fn destroyed(app: &AppHandle) {
    let main = app.state::<MainWindow>();
    let phase = main.0.lock().unwrap().finish_destruction();
    if let Some(phase) = phase {
        // 登录回调的轮询随 WebView 销毁，关闭它占用的监听端口。
        app.state::<CodexOAuthState>().0.cancel_browser_login();
        set_dock_visibility(app, false);
        crate::tray::set_lightweight_checked(app, true);
        log::info!("[app.lightweight] outcome=success action=release");
        if phase == Phase::Rebuilding {
            rebuild(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_desktop_configs_wait_for_the_first_page_before_showing() {
        for source in [
            include_str!("../tauri.conf.json"),
            include_str!("../tauri.macos.conf.json"),
        ] {
            let config: serde_json::Value = serde_json::from_str(source).unwrap();
            let window: tauri::utils::config::WindowConfig =
                serde_json::from_value(config["app"]["windows"][0].clone()).unwrap();
            assert_eq!(window.label, "main");
            assert!(!window.visible);
            assert!(!window.focus);
        }
        assert!(!STATE_FLAGS.contains(StateFlags::VISIBLE));
    }

    #[test]
    fn window_size_requires_a_valid_nonempty_archive() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("window.json");
        assert!(read_window_size(&path).is_none());
        for invalid in [
            "{",
            r#"{"width":0,"height":640}"#,
            r#"{"width":980,"height":0}"#,
        ] {
            std::fs::write(&path, invalid).unwrap();
            assert!(read_window_size(&path).is_none());
        }
        std::fs::write(&path, r#"{"width":980,"height":640}"#).unwrap();
        let saved = read_window_size(&path).unwrap();
        assert_eq!((saved.width, saved.height), (980, 640));
    }

    /// 尺寸存逻辑像素：物理像素除以缩放比，缩放比变了也保持用户看到的大小
    #[test]
    fn window_size_is_stored_in_logical_pixels() {
        let size = WindowSize::from_physical(PhysicalSize::new(1478, 1007), 1.5).unwrap();
        assert_eq!((size.width, size.height), (985, 671));
        assert!(WindowSize::from_physical(PhysicalSize::new(1478, 1007), 0.0).is_none());
    }

    /// 校正：真实客户区比目标少一截时，反推出要请求的逻辑尺寸
    #[test]
    fn corrected_size_compensates_the_frame_gap() {
        let saved = WindowSize {
            width: 1585,
            height: 991,
        };
        // 实测请求 1585x991 时真实客户区是 1585x962（高度少 29 逻辑像素）
        assert_eq!(
            corrected_size(&saved, 1.5, (2377, 1443)),
            Some((1585, 1020))
        );
        // 已经吻合就不必再校正
        assert_eq!(corrected_size(&saved, 1.5, (2377, 1486)), None);
    }

    #[test]
    fn plain_reopen_preserves_an_explicit_tray_destination() {
        let mut lifecycle = Lifecycle::default();
        lifecycle.queue(Destination::Main);
        assert_eq!(lifecycle.destination, Some(Destination::Main));
        lifecycle.queue(Destination::Settings);
        lifecycle.queue(Destination::Main);
        assert_eq!(lifecycle.destination, Some(Destination::Settings));
        lifecycle.queue(Destination::Accounts);
        assert_eq!(lifecycle.destination, Some(Destination::Accounts));
    }
    #[test]
    fn destroying_the_main_window_only_rebuilds_for_a_queued_open() {
        let mut initial = Lifecycle::default();
        assert_eq!(initial.finish_destruction(), None);

        let mut releasing = Lifecycle {
            phase: Phase::Destroying,
            ..Default::default()
        };
        assert_eq!(releasing.finish_destruction(), Some(Phase::TrayOnly));

        releasing.phase = Phase::Destroying;
        releasing.queue(Destination::Accounts);
        assert_eq!(releasing.finish_destruction(), Some(Phase::Rebuilding));
        assert_eq!(releasing.destination, Some(Destination::Accounts));
    }

    #[test]
    fn reading_the_destination_keeps_a_rebuilding_window_closed_to_reopen_requests() {
        let mut lifecycle = Lifecycle {
            phase: Phase::Rebuilding,
            destination: Some(Destination::Settings),
        };

        assert_eq!(lifecycle.take_destination(), Some(Destination::Settings));
        assert_eq!(lifecycle.phase, Phase::Rebuilding);
        lifecycle.queue(Destination::Accounts);
        lifecycle.queue(Destination::Main);

        assert_eq!(
            lifecycle.finish_startup(),
            Some((true, Some(Destination::Accounts)))
        );
        assert_eq!(lifecycle.phase, Phase::Ready);
        assert_eq!(lifecycle.finish_startup(), None);
    }

    #[test]
    fn lifecycle_guards_cover_every_phase_and_destination() {
        use Phase::*;
        for phase in [Starting, Ready, Destroying, TrayOnly, Rebuilding] {
            let starting = matches!(phase, Starting | Rebuilding);
            for destination in [
                None,
                Some(Destination::Main),
                Some(Destination::Settings),
                Some(Destination::Accounts),
            ] {
                let new = || Lifecycle { phase, destination };
                let window = MainWindow(Mutex::new(new()));
                assert_eq!(
                    window.keep_alive(),
                    matches!(phase, Destroying | TrayOnly | Rebuilding)
                );
                window.allow_close();
                let state = window.0.lock().unwrap();
                let expected = if phase == Destroying {
                    (phase, destination)
                } else {
                    (Ready, None)
                };
                assert_eq!((state.phase, state.destination), expected);

                let mut pending = new();
                assert_eq!(
                    pending.take_destination(),
                    if starting { destination } else { None }
                );
                assert_eq!(pending.phase, phase);
                assert_eq!(
                    pending.destination,
                    if starting { None } else { destination }
                );
                let mut startup = new();
                assert_eq!(
                    startup.finish_startup(),
                    starting.then_some((phase == Rebuilding, destination))
                );
                assert_eq!(startup.phase, if starting { Ready } else { phase });
                assert_eq!(
                    startup.destination,
                    if starting { None } else { destination }
                );

                let mut closing = new();
                let next = (phase == Destroying).then_some(if destination.is_some() {
                    Rebuilding
                } else {
                    TrayOnly
                });
                assert_eq!(closing.finish_destruction(), next);
                assert_eq!(
                    (closing.phase, closing.destination),
                    (next.unwrap_or(phase), destination)
                );
            }
        }
    }
}
