use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_log::log;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

use crate::error::{app_err, AppResult};

pub const STATE_FLAGS: StateFlags = StateFlags::SIZE
    .union(StateFlags::POSITION)
    .union(StateFlags::MAXIMIZED);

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

pub fn prepare(window: &WebviewWindow) {
    // macOS 的配置 visible:false 可能仍创建可见窗口，先隐藏，再让前端完成首绘。
    if let Err(error) = window.hide() {
        log::warn!("初始化窗口可见性失败: {error}");
    }
    #[cfg(windows)]
    {
        let icon = tauri::image::Image::from_bytes(crate::tray::ICON).expect("窗口图标解码失败");
        if let Err(error) = window.set_icon(icon) {
            log::warn!("设置窗口图标失败: {error}");
        }
    }
}

pub fn ready(app: &AppHandle) -> Option<Destination> {
    let main = app.state::<MainWindow>();
    let mut state = main.0.lock().unwrap();
    if matches!(state.phase, Phase::Destroying | Phase::TrayOnly) {
        return None;
    }
    let rebuilding = state.phase == Phase::Rebuilding;
    state.phase = Phase::Ready;
    let destination = state.destination.take();
    drop(state);
    if destination.is_some() {
        set_dock_visibility(app, true);
    }
    if rebuilding {
        crate::tray::set_lightweight_checked(app, false);
        log::info!("[app.lightweight] outcome=success action=restore");
    }
    destination
}

pub fn open(app: &AppHandle, destination: Destination) {
    let main = app.state::<MainWindow>();
    let mut state = main.0.lock().unwrap();
    match state.phase {
        Phase::Ready => {
            drop(state);
            if let Some(window) = app.get_webview_window("main") {
                set_dock_visibility(app, true);
                let result = window
                    .show()
                    .and_then(|()| window.unminimize())
                    .and_then(|()| window.set_focus());
                if let Err(error) = result {
                    log::warn!("恢复主窗口失败: {error}");
                }
                if destination != Destination::Main {
                    let _ = window.emit_to("main", "tray-open-page", destination);
                }
            }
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
            let window = WebviewWindowBuilder::from_config(&app, config)
                .and_then(|builder| builder.build())
                .map_err(|error| app_err!("重建主窗口失败: {error}"))?;
            prepare(&window);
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
        crate::tray::confirm_window_release(app, release);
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
}
