use super::{captured_pipes::CapturedPipes, win_error::WinError};
use std::mem::size_of;
use windows_sys::Win32::{Foundation::HANDLE, System::Threading::*};

pub(crate) struct StartupAttributes {
    _storage: Vec<usize>,
    handles: Vec<HANDLE>,
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
}
impl StartupAttributes {
    pub(crate) fn create(pipes: &CapturedPipes) -> Result<Self, String> {
        let mut bytes = 0;
        unsafe {
            InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut bytes);
        }
        if bytes == 0 {
            return Err(WinError::last("measure process attributes"));
        }
        let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let list = storage.as_mut_ptr().cast();
        if unsafe { InitializeProcThreadAttributeList(list, 1, 0, &mut bytes) } == 0 {
            return Err(WinError::last("initialize process attributes"));
        }
        let mut attributes = Self {
            _storage: storage,
            handles: vec![pipes.input(), pipes.output()],
            list,
        };
        if unsafe {
            UpdateProcThreadAttribute(
                attributes.list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                attributes.handles.as_mut_ptr().cast(),
                attributes.handles.len() * size_of::<HANDLE>(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        } == 0
        {
            return Err(WinError::last("limit child handle inheritance"));
        }
        Ok(attributes)
    }
    pub(crate) fn list(&self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.list
    }
}
impl Drop for StartupAttributes {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.list);
        }
    }
}
