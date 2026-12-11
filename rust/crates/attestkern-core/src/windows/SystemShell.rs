use super::win_error::WinError;
use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf};
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
pub(crate) struct SystemShell;
impl SystemShell {
    pub(crate) fn path() -> Result<PathBuf, String> {
        let mut buffer = vec![0u16; 32768];
        // SAFETY: buffer owns the advertised writable UTF-16 capacity.
        let size =
            unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
        if size == 0 || size >= buffer.len() {
            return Err(WinError::last("locate system shell"));
        }
        Ok(PathBuf::from(OsString::from_wide(&buffer[..size])).join("cmd.exe"))
    }
}
