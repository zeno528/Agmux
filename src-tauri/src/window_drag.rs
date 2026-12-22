use std::{cell::Cell, ptr::NonNull};

use block2::RcBlock;
use objc2::{rc::Retained, Message};
use objc2_app_kit::{NSEvent, NSEventMask, NSWindow};
use tauri::WebviewWindow;
use tauri_plugin_log::log;

thread_local! {
    static MOUSE_DOWN: Cell<Option<Retained<NSEvent>>> = const { Cell::new(None) };
}

pub fn install() {
    // 拖动 IPC 到达时 currentEvent 可能已被窗口激活事件替换。
    // 保留真实按下事件，让 WindowServer 使用原始坐标和点击次数。
    let handler = RcBlock::new(|event: NonNull<NSEvent>| {
        // SAFETY: AppKit 在主线程递交有效的 NSEvent。
        MOUSE_DOWN.set(Some(unsafe { event.as_ref() }.retain()));
        event.as_ptr()
    });
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::LeftMouseDown, &handler)
    };
    if monitor.is_none() {
        log::warn!("安装窗口拖动事件监视器失败");
    }
}

pub fn start(window: WebviewWindow) -> tauri::Result<()> {
    let handle = window.clone();
    window.run_on_main_thread(move || {
        let Some(event) = MOUSE_DOWN.take() else {
            return;
        };
        let Ok(raw) = handle.ns_window() else { return };
        // SAFETY: 当前在窗口主线程，handle 持有有效的 NSWindow。
        let native = unsafe { &*raw.cast::<NSWindow>() };
        if event.windowNumber() != native.windowNumber() {
            return;
        }
        match event.clickCount() {
            1 if NSEvent::pressedMouseButtons() & 1 != 0 => {
                native.performWindowDragWithEvent(&event)
            }
            2 => native.performZoom(None),
            _ => {}
        }
    })
}
