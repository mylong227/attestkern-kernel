use super::win_error::WinError;
use std::mem::{size_of, zeroed};
use windows_sys::Win32::{Foundation::HANDLE, Security::*};
pub(crate) struct ProcessSecurity {
    descriptor: Box<SECURITY_DESCRIPTOR>,
    _acl: Vec<usize>,
}
impl ProcessSecurity {
    pub(crate) fn create(token: HANDLE) -> Result<Self, String> {
        let mut size = 0;
        unsafe {
            GetTokenInformation(token, TokenDefaultDacl, std::ptr::null_mut(), 0, &mut size);
        }
        if size < size_of::<TOKEN_DEFAULT_DACL>() as u32 {
            return Err(WinError::last("measure child object DACL"));
        }
        let mut acl = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
        if unsafe {
            GetTokenInformation(
                token,
                TokenDefaultDacl,
                acl.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        } == 0
        {
            return Err(WinError::last("read child object DACL"));
        }
        let token_acl = unsafe { &*acl.as_ptr().cast::<TOKEN_DEFAULT_DACL>() };
        if token_acl.DefaultDacl.is_null() {
            return Err("restricted token has no default DACL".into());
        }
        let mut descriptor: Box<SECURITY_DESCRIPTOR> = Box::new(unsafe { zeroed() });
        let pointer = (&mut *descriptor as *mut SECURITY_DESCRIPTOR).cast();
        if unsafe { InitializeSecurityDescriptor(pointer, 1) } == 0
            || unsafe { SetSecurityDescriptorDacl(pointer, 1, token_acl.DefaultDacl, 0) } == 0
        {
            return Err(WinError::last("initialize child object security"));
        }
        Ok(Self {
            descriptor,
            _acl: acl,
        })
    }
    pub(crate) fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: (&*self.descriptor as *const SECURITY_DESCRIPTOR)
                .cast_mut()
                .cast(),
            bInheritHandle: 0,
        }
    }
}
