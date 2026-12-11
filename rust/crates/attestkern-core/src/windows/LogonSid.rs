use super::win_error::WinError;
use windows_sys::Win32::{
    Foundation::HANDLE, Security::*, System::SystemServices::SE_GROUP_LOGON_ID,
};
pub(crate) struct LogonSid {
    storage: Vec<u32>,
}
impl LogonSid {
    pub(crate) fn read(token: HANDLE) -> Result<Self, String> {
        let mut size = 0;
        // SAFETY: the first call measures a variable-size TOKEN_GROUPS allocation.
        unsafe {
            GetTokenInformation(token, TokenGroups, std::ptr::null_mut(), 0, &mut size);
        }
        if size < std::mem::size_of::<TOKEN_GROUPS>() as u32 {
            return Err(WinError::last("measure logon groups"));
        }
        let mut groups = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
        if unsafe {
            GetTokenInformation(
                token,
                TokenGroups,
                groups.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        } == 0
        {
            return Err(WinError::last("read logon groups"));
        }
        let header = unsafe { &*groups.as_ptr().cast::<TOKEN_GROUPS>() };
        let offset = std::mem::offset_of!(TOKEN_GROUPS, Groups);
        let count = header.GroupCount as usize;
        if count > (size as usize - offset) / std::mem::size_of::<SID_AND_ATTRIBUTES>() {
            return Err("invalid logon group length".into());
        }
        let entries = unsafe { std::slice::from_raw_parts(header.Groups.as_ptr(), count) };
        let sid = entries
            .iter()
            .find(|group| group.Attributes & SE_GROUP_LOGON_ID as u32 == SE_GROUP_LOGON_ID as u32)
            .ok_or("token has no logon SID")?
            .Sid;
        let bytes = unsafe { GetLengthSid(sid) };
        if bytes == 0 || bytes > 1024 {
            return Err("invalid logon SID length".into());
        }
        let mut storage = vec![0u32; (bytes as usize).div_ceil(4)];
        if unsafe { CopySid(bytes, storage.as_mut_ptr().cast(), sid) } == 0 {
            return Err(WinError::last("copy logon SID"));
        }
        Ok(Self { storage })
    }
    pub(crate) fn raw(&self) -> PSID {
        self.storage.as_ptr().cast_mut().cast()
    }
}
