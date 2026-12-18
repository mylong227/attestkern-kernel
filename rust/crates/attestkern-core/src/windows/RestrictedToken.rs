use super::{
    local_memory::LocalMemory, logon_sid::LogonSid, restricted_sid::RestrictedSid,
    win_error::WinError, win_handle::WinHandle,
};
use windows_sys::Win32::{
    Foundation::{GENERIC_ALL, HANDLE},
    Security::Authorization::*,
    Security::*,
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

pub(crate) struct RestrictedToken {
    handle: WinHandle,
}
impl RestrictedToken {
    pub(crate) fn create(sid: &RestrictedSid) -> Result<Self, String> {
        let mut original = std::ptr::null_mut();
        let access = TOKEN_DUPLICATE
            | TOKEN_QUERY
            | TOKEN_ASSIGN_PRIMARY
            | TOKEN_ADJUST_DEFAULT
            | TOKEN_ADJUST_PRIVILEGES;
        if unsafe { OpenProcessToken(GetCurrentProcess(), access, &mut original) } == 0 {
            return Err(WinError::last("open process token"));
        }
        let original = WinHandle::owned(original, "open process token")?;
        let logon = LogonSid::read(original.raw())?;
        let world_text: Vec<u16> = "S-1-1-0".encode_utf16().chain(Some(0)).collect();
        let mut world = std::ptr::null_mut();
        if unsafe { ConvertStringSidToSidW(world_text.as_ptr(), &mut world) } == 0 {
            return Err(WinError::last("create system compatibility SID"));
        }
        let world = LocalMemory::owned(world);
        let restricting = [
            SID_AND_ATTRIBUTES {
                Sid: sid.raw(),
                Attributes: 0,
            },
            SID_AND_ATTRIBUTES {
                Sid: logon.raw(),
                Attributes: 0,
            },
            SID_AND_ATTRIBUTES {
                Sid: world.raw(),
                Attributes: 0,
            },
        ];
        let mut token = std::ptr::null_mut();
        if unsafe {
            CreateRestrictedToken(
                original.raw(),
                DISABLE_MAX_PRIVILEGE | LUA_TOKEN | WRITE_RESTRICTED,
                0,
                std::ptr::null(),
                0,
                std::ptr::null(),
                restricting.len() as u32,
                restricting.as_ptr(),
                &mut token,
            )
        } == 0
        {
            return Err(WinError::last("create write-restricted token"));
        }
        let token = Self {
            handle: WinHandle::owned(token, "create restricted token")?,
        };
        token.default_dacl(logon.raw())?;
        token.enable_traversal()?;
        Ok(token)
    }
    fn enable_traversal(&self) -> Result<(), String> {
        let name: Vec<u16> = "SeChangeNotifyPrivilege"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let mut privilege = unsafe { std::mem::zeroed() };
        if unsafe { LookupPrivilegeValueW(std::ptr::null(), name.as_ptr(), &mut privilege) } == 0 {
            return Err(WinError::last("lookup traversal privilege"));
        }
        let privileges = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: privilege,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };
        unsafe {
            windows_sys::Win32::Foundation::SetLastError(0);
        }
        if unsafe {
            AdjustTokenPrivileges(
                self.raw(),
                0,
                &privileges,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        } == 0
            || unsafe { windows_sys::Win32::Foundation::GetLastError() } != 0
        {
            return Err(WinError::last("enable traversal privilege"));
        }
        Ok(())
    }
    pub(crate) fn raw(&self) -> HANDLE {
        self.handle.raw()
    }
    fn default_dacl(&self, sid: PSID) -> Result<(), String> {
        let mut size = 0;
        unsafe {
            GetTokenInformation(
                self.raw(),
                TokenDefaultDacl,
                std::ptr::null_mut(),
                0,
                &mut size,
            );
        }
        if size < std::mem::size_of::<TOKEN_DEFAULT_DACL>() as u32 {
            return Err(WinError::last("measure token DACL"));
        }
        let mut storage = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
        if unsafe {
            GetTokenInformation(
                self.raw(),
                TokenDefaultDacl,
                storage.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        } == 0
        {
            return Err(WinError::last("read token DACL"));
        }
        let old = unsafe { &*(storage.as_ptr().cast::<TOKEN_DEFAULT_DACL>()) };
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: GENERIC_ALL,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: 0,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: std::ptr::null_mut(),
                MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid.cast(),
            },
        };
        let mut acl = std::ptr::null_mut();
        let status = unsafe { SetEntriesInAclW(1, &entry, old.DefaultDacl, &mut acl) };
        if status != 0 {
            return Err(WinError::code("extend token DACL", status));
        }
        let memory = LocalMemory::owned(acl.cast());
        let updated = TOKEN_DEFAULT_DACL {
            DefaultDacl: memory.raw().cast(),
        };
        if unsafe {
            SetTokenInformation(
                self.raw(),
                TokenDefaultDacl,
                (&updated as *const TOKEN_DEFAULT_DACL).cast(),
                std::mem::size_of_val(&updated) as u32,
            )
        } == 0
        {
            return Err(WinError::last("set token DACL"));
        }
        Ok(())
    }
}
