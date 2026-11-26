pub struct ProcessOutput {
    pub output: String,
    pub exit_code: u32,
    pub timed_out: bool,
    pub truncated: bool,
}
