use super::{wide_string::WideString, win_error::WinError, win_handle::WinHandle};
use std::{ffi::OsStr, mem::size_of, os::windows::io::FromRawHandle};
use windows_sys::Win32::{
    Foundation::*, Security::SECURITY_ATTRIBUTES, Storage::FileSystem::*, System::Pipes::CreatePipe,
};

pub(crate) struct CapturedPipes {
    read: Option<WinHandle>,
    write: Option<WinHandle>,
    input: WinHandle,
}
impl CapturedPipes {
    pub(crate) fn create() -> Result<Self, String> {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: std::ptr::null_mut(),
            bInheritHandle: 1,
        };
        let mut read = std::ptr::null_mut();
        let mut write = std::ptr::null_mut();
        if unsafe { CreatePipe(&mut read, &mut write, &attributes, 0) } == 0 {
            return Err(WinError::last("create sandbox output pipe"));
        }
        let read = WinHandle::owned(read, "open pipe reader")?;
        let write = WinHandle::owned(write, "open pipe writer")?;
        if unsafe { SetHandleInformation(read.raw(), HANDLE_FLAG_INHERIT, 0) } == 0 {
            return Err(WinError::last("restrict inherited pipe handles"));
        }
        let nul = WideString::new(OsStr::new("NUL"))?;
        let input = unsafe {
            CreateFileW(
                nul.as_ptr(),
                GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                &attributes,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        let input = WinHandle::owned(input, "open sandbox stdin")?;
        Ok(Self {
            read: Some(read),
            write: Some(write),
            input,
        })
    }
    pub(crate) fn input(&self) -> HANDLE {
        self.input.raw()
    }
    pub(crate) fn output(&self) -> HANDLE {
        self.write
            .as_ref()
            .expect("output pipe before launch")
            .raw()
    }
    pub(crate) fn reader(&mut self) -> std::fs::File {
        drop(self.write.take());
        let handle = self
            .read
            .take()
            .expect("output reader used once")
            .into_raw();
        unsafe { std::fs::File::from_raw_handle(handle) }
    }
}
