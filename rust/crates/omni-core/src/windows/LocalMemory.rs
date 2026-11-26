use std::ffi::c_void;
use windows_sys::Win32::Foundation::LocalFree;

pub(crate) struct LocalMemory {
    pointer: *mut c_void,
}
impl LocalMemory {
    pub(crate) fn owned(pointer: *mut c_void) -> Self {
        Self { pointer }
    }
    pub(crate) fn raw(&self) -> *mut c_void {
        self.pointer
    }
}
impl Drop for LocalMemory {
    fn drop(&mut self) {
        if !self.pointer.is_null() {
            unsafe {
                LocalFree(self.pointer);
            }
        }
    }
}
