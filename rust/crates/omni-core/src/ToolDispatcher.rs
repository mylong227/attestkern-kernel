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
                Self::root(root)?.list(ToolParameters::optional(args, "path", ".")?)?
            }
            "fs.read_file" => Self::root(root)?.read(ToolParameters::required(args, "path")?)?,
            "fs.write_file" => {
                Self::root(root)?.write(
                    ToolParameters::required(args, "path")?,
                    ToolParameters::optional(args, "content", "")?,
                )?;
                "已写入".into()
            }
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
