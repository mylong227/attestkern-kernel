use super::{local_memory::LocalMemory, wide_string::WideString, win_error::WinError};
use crate::Sha256Hex;
use sha2::{Digest, Sha256};
use std::{ffi::OsStr, path::Path};
use windows_sys::Win32::Security::{Authorization::ConvertStringSidToSidW, PSID};

pub(crate) struct RestrictedSid {
    memory: LocalMemory,
    key: String,
}
impl RestrictedSid {
    pub(crate) fn create(root: &Path) -> Result<Self, String> {
        let digest = Sha256::digest(root.to_string_lossy().to_lowercase().as_bytes());
        let key = Sha256Hex::encode(digest.as_slice());
        let mut name = String::from("S-1-9-1330466377-1");
        for part in digest.as_chunks::<4>().0 {
            name.push_str(&format!("-{}", u32::from_le_bytes(*part)));
        }
        let text = WideString::new(OsStr::new(&name))?;
        let mut sid = std::ptr::null_mut();
        if unsafe { ConvertStringSidToSidW(text.as_ptr(), &mut sid) } == 0 {
            return Err(WinError::last("create workspace SID"));
        }
        Ok(Self {
            memory: LocalMemory::owned(sid),
            key,
        })
    }
    pub(crate) fn raw(&self) -> PSID {
        self.memory.raw()
    }
    pub(crate) fn mutex_name(&self) -> String {
        format!("Global\\AttestKernel.NativeWrite.{}", self.key)
    }
}
