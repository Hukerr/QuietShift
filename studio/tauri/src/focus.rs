//! WebView2 can own keyboard focus even when Tao's top-level focus flag is false.
use windows_sys::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{
        GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, IsChild, GUITHREADINFO,
    },
};

pub(super) fn owns_input(window: HWND) -> bool {
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: the HWND comes from this WebviewWindow. These APIs copy into a
    // properly sized stack structure, and do not transfer ownership of handles.
    unsafe {
        let tid = GetWindowThreadProcessId(window, std::ptr::null_mut());
        if tid == 0 || GetGUIThreadInfo(tid, &mut info) == 0 {
            return false;
        }
        let foreground = GetForegroundWindow();
        // A private non-input desktop can have no foreground window. Always
        // require the owner thread's active window AND a focused control.
        (foreground.is_null() || foreground == window)
            && info.hwndActive == window
            && !info.hwndFocus.is_null()
            && (info.hwndFocus == window || IsChild(window, info.hwndFocus) != 0)
    }
}
