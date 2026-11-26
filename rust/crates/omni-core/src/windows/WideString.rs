use std::{ffi::OsStr, os::windows::ffi::OsStrExt};

pub(crate) struct WideString {
    units: Vec<u16>,
}
impl WideString {
    pub(crate) fn new(value: &OsStr) -> Result<Self, String> {
        let mut units: Vec<u16> = value.encode_wide().collect();
        if units.contains(&0) {
            return Err("NUL in Windows process argument".into());
        }
        units.push(0);
        Ok(Self { units })
    }
    pub(crate) fn as_ptr(&self) -> *const u16 {
        self.units.as_ptr()
    }
}
