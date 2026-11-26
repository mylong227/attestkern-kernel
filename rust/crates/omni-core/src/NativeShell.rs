use crate::{
    process_output::ProcessOutput, tool_error::ToolError, tool_parameters::ToolParameters, Sandbox,
};
use serde_json::Value;
use std::{path::Path, time::Duration};
pub struct NativeShell;
impl NativeShell {
    pub(crate) fn run(root: &Path, args: &Value) -> Result<String, ToolError> {
        let command = ToolParameters::required(args, "command")?;
        Sandbox::check_command(command).map_err(ToolError::denied)?;
        let timeout = ToolParameters::timeout(args)?;
        let result = Self::isolated(root, command, Duration::from_millis(timeout))
            .map_err(ToolError::failed)?;
        if result.timed_out {
            return Err(ToolError::failed("sandbox command timed out"));
        }
        if result.truncated {
            return Err(ToolError::failed("sandbox output exceeded 1 MiB"));
        }
        if result.exit_code != 0 {
            return Err(ToolError::failed(format!(
                "command exited {}: {}",
                result.exit_code, result.output
            )));
        }
        Ok(result.output.trim_end().to_string())
    }
    pub fn isolated(
        root: &Path,
        command: &str,
        timeout: Duration,
    ) -> Result<ProcessOutput, String> {
        if command.is_empty() || command.contains('\0') || command.len() > 65536 {
            return Err("invalid sandbox command".into());
        }
        if timeout.is_zero() || timeout > Duration::from_secs(300) {
            return Err("invalid sandbox timeout".into());
        }
        #[cfg(windows)]
        {
            crate::windows::windows_sandbox::WindowsSandbox::run(root, command, timeout)
        }
        #[cfg(not(windows))]
        {
            let _ = (root, command, timeout);
            Err("native shell isolation is only available on Windows; use the TypeScript platform sandbox".into())
        }
    }
}
