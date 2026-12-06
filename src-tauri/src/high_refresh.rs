//! macOS：关闭 WebKit 的 near-60fps 页面渲染钳制，让 rAF 跟随显示器刷新率。
//!
//! WebKit 没有公开开关，只能用私有 SPI；任一 selector 缺失时静默保持默认帧率。
//! 必须在窗口首次显示前调用：WebKit 在页面变为可见时采样该偏好。

use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
use std::ffi::{c_char, CStr};

#[cfg(target_os = "macos")]
use objc2::rc::Retained;
#[cfg(target_os = "macos")]
use objc2::runtime::{AnyClass, AnyObject, Bool};
#[cfg(target_os = "macos")]
use objc2::{msg_send, sel};
#[cfg(target_os = "macos")]
use tauri_plugin_log::log;

#[cfg(target_os = "macos")]
const NEAR_60_FPS_FEATURE: &CStr = c"PreferPageRenderingUpdatesNear60FPSEnabled";

pub fn unlock(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    if let Err(error) = window.with_webview(|webview| {
        // SAFETY: Tauri 在主线程执行回调，inner() 是该窗口自己的 live WKWebView。
        unsafe { disable_near_60fps(webview.inner() as *mut AnyObject) }
    }) {
        log::warn!("关闭 WebKit 60fps 钳制失败: {error}");
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

#[cfg(target_os = "macos")]
unsafe fn disable_near_60fps(web_view: *mut AnyObject) {
    let Some(web_view) = web_view.as_ref() else {
        return;
    };
    let Some(feature) = near_60_fps_feature() else {
        log::warn!("WebKit 未暴露 near-60fps feature，保持默认帧率");
        return;
    };
    // configuration 返回副本，但与 live WKPreferences 共享同一实例。
    let configuration: Retained<AnyObject> = msg_send![web_view, configuration];
    let preferences: Retained<AnyObject> = msg_send![&*configuration, preferences];
    let responds: Bool =
        msg_send![&*preferences, respondsToSelector: sel!(_setEnabled:forFeature:)];
    if !responds.as_bool() {
        log::warn!("WKPreferences 不响应 _setEnabled:forFeature:，保持默认帧率");
        return;
    }
    let _: () = msg_send![&*preferences, _setEnabled: Bool::new(false), forFeature: &*feature];
    log::info!("[app.render] outcome=success msg=\"已关闭 WebKit near-60fps 钳制\"");
}

#[cfg(target_os = "macos")]
unsafe fn near_60_fps_feature() -> Option<Retained<AnyObject>> {
    let class = AnyClass::get(c"WKPreferences")?;
    let responds: Bool = msg_send![class, respondsToSelector: sel!(_features)];
    if !responds.as_bool() {
        return None;
    }
    let features: Retained<AnyObject> = msg_send![class, _features];
    let count: usize = msg_send![&*features, count];
    (0..count).find_map(|index| {
        let feature: Retained<AnyObject> = msg_send![&*features, objectAtIndex: index];
        let key: Retained<AnyObject> = msg_send![&*feature, key];
        let utf8: *const c_char = msg_send![&*key, UTF8String];
        (!utf8.is_null() && CStr::from_ptr(utf8) == NEAR_60_FPS_FEATURE).then_some(feature)
    })
}
