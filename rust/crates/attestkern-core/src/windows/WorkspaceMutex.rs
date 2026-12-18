use super::{
    restricted_sid::RestrictedSid, wide_string::WideString, win_error::WinError,
    win_handle::WinHandle,
};
use std::ffi::OsStr;
use windows_sys::Win32::{
    Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
};

pub(crate) struct WorkspaceMutex {
    handle: WinHandle,
    locked: bool,
}
impl WorkspaceMutex {
    pub(crate) fn lock(sid: &RestrictedSid, timeout: u32) -> Result<Self, String> {
        let name = WideString::new(OsStr::new(&sid.mutex_name()))?;
        let raw = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        let handle = WinHandle::owned(raw, "create workspace mutex")?;
        let mut guard = Self {
            handle,
            locked: false,
        };
        match unsafe { WaitForSingleObject(guard.handle.raw(), timeout) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => {
                guard.locked = true;
                Ok(guard)
            }
            WAIT_TIMEOUT => Err("workspace sandbox is busy".into()),
            _ => Err(WinError::last("lock native workspace")),
        }
    }
}
impl Drop for WorkspaceMutex {
    fn drop(&mut self) {
        if self.locked {
            unsafe {
                ReleaseMutex(self.handle.raw());
            }
        }
    }
}
