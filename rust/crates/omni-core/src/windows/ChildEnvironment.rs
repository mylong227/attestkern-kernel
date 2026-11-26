use crate::policy::ALLOWED_ENV;
use std::{collections::BTreeMap, os::windows::ffi::OsStrExt};
pub(crate) struct ChildEnvironment;
impl ChildEnvironment {
    pub(crate) fn build() -> Result<Vec<u16>, String> {
        let mut entries = BTreeMap::new();
        for (key, value) in std::env::vars_os() {
            let name = key.to_string_lossy().to_ascii_uppercase();
            if ALLOWED_ENV.contains(&name.as_str()) {
                entries.insert(name, value);
            }
        }
        let mut block = Vec::new();
        for (key, value) in entries {
            block.extend(key.encode_utf16());
            block.push(61);
            block.extend(value.encode_wide());
            block.push(0);
        }
        block.push(0);
        if block.len() == 1 {
            block.push(0);
        }
        if block.len() > 32767 {
            return Err("sandbox environment exceeds Windows limit".into());
        }
        Ok(block)
    }
}
