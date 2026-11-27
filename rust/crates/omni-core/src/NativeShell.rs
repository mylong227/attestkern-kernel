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
        // R13：结果语义与 TS `ShellTool` 逐字节对齐（状态优先级 取消>超时>截断>退出码；
        // 文案镜像 shellTool.ts，成功输出不 trim——TS composeOutput 保留原始字节）。
        if result.timed_out {
            return Err(ToolError::denied(format!("命令超时（{timeout}ms）")));
        }
        if result.truncated {
            return Err(ToolError::denied("输出超出上限（1048576 字节），已终止命令"));
        }
        if result.exit_code != 0 {
            return Err(ToolError::denied(format!("命令退出码 {}", result.exit_code)));
        }
        Ok(result.output)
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
