use super::win_error::WinError;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};

pub(crate) struct WinHandle {
    handle: HANDLE,
}
impl WinHandle {
    pub(crate) fn owned(handle: HANDLE, operation: &str) -> Result<Self, String> {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            Err(WinError::last(operation))
        } else {
            Ok(Self { handle })
        }
    }
    pub(crate) fn raw(&self) -> HANDLE {
        self.handle
    }
    pub(crate) fn into_raw(self) -> HANDLE {
        let handle = self.handle;
        std::mem::forget(self);
        handle
    }
}
impl Drop for WinHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.handle);
        }
    }
}
