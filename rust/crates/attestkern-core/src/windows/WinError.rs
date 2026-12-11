pub(crate) struct WinError;
impl WinError {
    pub(crate) fn last(operation: &str) -> String {
        format!("{operation}: {}", std::io::Error::last_os_error())
    }
    pub(crate) fn code(operation: &str, code: u32) -> String {
        format!(
            "{operation}: {}",
            std::io::Error::from_raw_os_error(code as i32)
        )
    }
}
