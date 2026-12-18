use super::{
    local_memory::LocalMemory, restricted_sid::RestrictedSid, wide_string::WideString,
    win_error::WinError, win_handle::WinHandle,
};
use std::path::Path;
use windows_sys::Win32::{Security::Authorization::*, Security::*, Storage::FileSystem::*};

pub(crate) struct WorkspaceAccess {
    directory: WinHandle,
    _baseline: LocalMemory,
    original_dacl: *mut ACL,
    restore_flags: OBJECT_SECURITY_INFORMATION,
    restored: bool,
}
impl WorkspaceAccess {
    pub(crate) fn grant(root: &Path, sid: &RestrictedSid) -> Result<Self, String> {
        let path = WideString::new(root.as_os_str())?;
        let handle = unsafe {
            CreateFileW(
                path.as_ptr(),
                READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        let directory = WinHandle::owned(handle, "open workspace directory for DACL update")?;
        let mut information = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::zeroed();
        if unsafe { GetFileInformationByHandle(directory.raw(), information.as_mut_ptr()) } == 0 {
            return Err(WinError::last("inspect workspace handle"));
        }
        let information = unsafe { information.assume_init() };
        if information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || information.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
        {
            return Err("sandbox root must be a real directory".into());
        }
        let mut descriptor = std::ptr::null_mut();
        let mut old_acl = std::ptr::null_mut();
        let status = unsafe {
            GetSecurityInfo(
                directory.raw(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut old_acl,
                std::ptr::null_mut(),
                &mut descriptor,
            )
        };
        if status != 0 {
            return Err(WinError::code("read workspace DACL", status));
        }
        let original = LocalMemory::owned(descriptor);
        if old_acl.is_null() {
            return Err("sandbox workspace must have an explicit access-control list".into());
        }
        let mut control = 0;
        let mut revision = 0;
        if unsafe { GetSecurityDescriptorControl(original.raw(), &mut control, &mut revision) } == 0
        {
            return Err(WinError::last("read workspace inheritance"));
        }
        let restore_flags = DACL_SECURITY_INFORMATION
            | if control & SE_DACL_PROTECTED != 0 {
                PROTECTED_DACL_SECURITY_INFORMATION
            } else {
                UNPROTECTED_DACL_SECURITY_INFORMATION
            };
        let revoke = EXPLICIT_ACCESS_W {
            grfAccessPermissions: 0,
            grfAccessMode: REVOKE_ACCESS,
            grfInheritance: 0,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: std::ptr::null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid.raw().cast(),
            },
        };
        let mut baseline = std::ptr::null_mut();
        let status = unsafe { SetEntriesInAclW(1, &revoke, old_acl, &mut baseline) };
        if status != 0 {
            return Err(WinError::code("recover workspace DACL", status));
        }
        let mut access = Self {
            directory,
            _baseline: LocalMemory::owned(baseline.cast()),
            original_dacl: baseline,
            restore_flags,
            restored: false,
        };
        access.apply(sid)?;
        Ok(access)
    }
    fn apply(&mut self, sid: &RestrictedSid) -> Result<(), String> {
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: FILE_GENERIC_READ
                | FILE_GENERIC_WRITE
                | FILE_GENERIC_EXECUTE
                | DELETE,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: std::ptr::null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid.raw().cast(),
            },
        };
        let mut acl = std::ptr::null_mut();
        let status = unsafe { SetEntriesInAclW(1, &entry, self.original_dacl, &mut acl) };
        if status != 0 {
            return Err(WinError::code("grant workspace SID", status));
        }
        let acl = LocalMemory::owned(acl.cast());
        let status = unsafe {
            SetSecurityInfo(
                self.directory.raw(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                acl.raw().cast(),
                std::ptr::null(),
            )
        };
        if status != 0 {
            return Err(WinError::code("apply workspace SID", status));
        }
        Ok(())
    }
    pub(crate) fn restore(&mut self) -> Result<(), String> {
        if self.restored {
            return Ok(());
        }
        let status = unsafe {
            SetSecurityInfo(
                self.directory.raw(),
                SE_FILE_OBJECT,
                self.restore_flags,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                self.original_dacl,
                std::ptr::null(),
            )
        };
        if status != 0 {
            return Err(WinError::code("restore workspace DACL", status));
        }
        self.restored = true;
        Ok(())
    }
}
impl Drop for WorkspaceAccess {
    fn drop(&mut self) {
        let _ = self.restore();
    }
}
