use crate::{tool_error::ToolError, tool_parameters::ToolParameters};
use serde_json::Value;

pub(crate) struct EchoTool;

impl EchoTool {
    pub(crate) fn run(args: &Value) -> Result<String, ToolError> {
        let text = ToolParameters::required(args, "text")?;
        if text.len() > 1024 * 1024 {
            return Err(ToolError::denied("echo text exceeds 1 MiB"));
        }
        Ok(format!("echo: {text}"))
    }
}
