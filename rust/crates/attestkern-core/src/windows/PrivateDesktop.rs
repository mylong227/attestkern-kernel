use super::{
    local_memory::LocalMemory, restricted_sid::RestrictedSid, wide_string::WideString,
    win_error::WinError,
};
use std::{
    ffi::OsStr,
    sync::atomic::{AtomicU64, Ordering},
};
use windows_sys::Win32::{
    Foundation::GENERIC_ALL, Security::Authorization::*, Security::*,
    System::StationsAndDesktops::*,
};
pub(crate) struct PrivateDesktop {
    handle: HDESK,
    name: WideString,
}
impl PrivateDesktop {
    pub(crate) fn create(sid: &RestrictedSid) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "AttestKernel-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let desktop_name = name.clone();
        let name = WideString::new(OsStr::new(&name))?;
        // A separate desktop avoids exposing the host application's windows to the child.
        let handle = unsafe {
            CreateDesktopW(
                name.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0,
                GENERIC_ALL,
                std::ptr::null(),
            )
        };
        if handle.is_null() {
            return Err(WinError::last("create isolated desktop"));
        }
        let mut station = vec![0u16; 1024];
        let mut needed = 0;
        let station_handle = unsafe { GetProcessWindowStation() };
        if unsafe {
            GetUserObjectInformationW(
                station_handle,
                UOI_NAME,
                station.as_mut_ptr().cast(),
                (station.len() * 2) as u32,
                &mut needed,
            )
        } == 0
        {
            unsafe {
                CloseDesktop(handle);
            }
            return Err(WinError::last("read window station name"));
        }
        let length = station
            .iter()
            .position(|unit| *unit == 0)
            .ok_or("invalid window station name")?;
        let qualified = format!(
            "{}\\{}",
            String::from_utf16_lossy(&station[..length]),
            desktop_name
        );
        let desktop = Self {
            handle,
            name: WideString::new(OsStr::new(&qualified))?,
        };
        desktop.grant(sid)?;
        Ok(desktop)
    }
    pub(crate) fn name(&self) -> *const u16 {
        self.name.as_ptr()
    }
    fn grant(&self, sid: &RestrictedSid) -> Result<(), String> {
        let mut descriptor = std::ptr::null_mut();
        let mut old = std::ptr::null_mut();
        let status = unsafe {
            GetSecurityInfo(
                self.handle,
                SE_WINDOW_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut old,
                std::ptr::null_mut(),
                &mut descriptor,
            )
        };
        if status != 0 {
            return Err(WinError::code("read private desktop DACL", status));
        }
        let _descriptor = LocalMemory::owned(descriptor);
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: GENERIC_ALL,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: 0,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: std::ptr::null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid.raw().cast(),
            },
        };
        let mut acl = std::ptr::null_mut();
        let status = unsafe { SetEntriesInAclW(1, &entry, old, &mut acl) };
        if status != 0 {
            return Err(WinError::code("grant private desktop SID", status));
        }
        let acl = LocalMemory::owned(acl.cast());
        let status = unsafe {
            SetSecurityInfo(
                self.handle,
                SE_WINDOW_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                acl.raw().cast(),
                std::ptr::null(),
            )
        };
        if status != 0 {
            return Err(WinError::code("set private desktop DACL", status));
        }
        Ok(())
    }
}
impl Drop for PrivateDesktop {
    fn drop(&mut self) {
        unsafe {
            CloseDesktop(self.handle);
        }
    }
}
