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
        // R34：TS 钳制口径（clamp 永不拒范围）——range 内取值，与 shellTool 同语义。
        let timeout = ToolParameters::timeout(args)?;
        let result = Self::isolated(root, command, Duration::from_millis(timeout))
            .map_err(ToolError::failed)?;
        // R34：partial output 载体补齐（审查 P2-13 收口）——超时/截断/非零退出把已产生
        // 输出经 ToolError.output 带回（TS exitFailure 对齐）；frameHint 是 TS 侧结果管线
        // 职责，native 面不复制。超时钳制 [1000,300000]（原生沙箱硬上限；TS 上限 600000，
        // 差异段是禁区维持的原因之一）。
        if result.timed_out {
            return Err(ToolError::denied_with_output(
                format!("命令超时（{timeout}ms）"),
                result.output,
            ));
        }
        if result.truncated {
            return Err(ToolError::denied_with_output(
                "输出超出上限（1048576 字节），已终止命令",
                result.output,
            ));
        }
        if result.exit_code != 0 {
            return Err(ToolError::denied_with_output(
                format!("命令退出码 {}", result.exit_code),
                result.output,
            ));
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
