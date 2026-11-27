use crate::{
    arithmetic_parser::ArithmeticParser, clock::Clock, echo_tool::EchoTool,
    native_shell::NativeShell, tool_catalog::ToolCatalog, tool_error::ToolError,
    tool_execution::ToolExecution, tool_parameters::ToolParameters, workspace_root::WorkspaceRoot,
};
use serde_json::Value;

pub(crate) struct ToolDispatcher;

impl ToolDispatcher {
    pub(crate) fn run(root: Option<&WorkspaceRoot>, name: &str, args: &Value) -> ToolExecution {
        if !args.is_object() {
            return ToolExecution::failure(ToolError::denied("tool args must be an object"));
        }
        if !ToolCatalog::contains(name) {
            return ToolExecution::failure(ToolError::failed(format!("工具不存在: {name}")));
        }
        match Self::execute(root, name, args) {
            Ok(value) => value,
            Err(error) => ToolExecution::failure(error),
        }
    }
    fn execute(
        root: Option<&WorkspaceRoot>,
        name: &str,
        args: &Value,
    ) -> Result<ToolExecution, ToolError> {
        let output = match name {
            "echo" => EchoTool::run(args)?,
            "now" => Clock::now()?,
            "math.eval" => {
                ArithmeticParser::evaluate(ToolParameters::required(args, "expression")?)
                    .map_err(ToolError::failed)?
            }
            "fs.list_dir" => {
                Self::root(root)?.list(&ToolParameters::coerced(args, "path")?.unwrap_or_else(|| ".".into()))?
            }
            // R10：read_file 对齐 TS 面（offset/limit/numbered）；非数值实参按 TS 语义忽略。
            "fs.read_file" => Self::root(root)?.read(
                &ToolParameters::coerced(args, "path")?.unwrap_or_default(),
                ToolParameters::optional_number(args, "offset")?,
                ToolParameters::optional_number(args, "limit")?,
                args.get("numbered") != Some(&Value::Bool(false)),
            )?,
            // R11：write 输出成功文案（`已写入 <相对路径>` / 无变化跳写）。
            // P2-7：TS 对 path/content 宽容强转（String(value ?? '')：null/缺省 ⇒ 空串，
            // 数字/布尔转文本）——fs 工具臂对齐；echo 等保持严格。
            "fs.write_file" => Self::root(root)?.write(
                &ToolParameters::coerced(args, "path")?.unwrap_or_default(),
                &ToolParameters::coerced(args, "content")?.unwrap_or_default(),
            )?,
            "shell.run" => {
                let mut result =
                    ToolExecution::success(NativeShell::run(Self::root(root)?.path(), args)?);
                result.wrapped = true;
                return Ok(result);
            }
            _ => return Err(ToolError::failed("unknown native tool")),
        };
        Ok(ToolExecution::success(output))
    }
    fn root(root: Option<&WorkspaceRoot>) -> Result<&WorkspaceRoot, ToolError> {
        root.ok_or_else(|| ToolError::denied("native workspace root is unavailable"))
    }
}
