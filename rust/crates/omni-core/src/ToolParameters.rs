use crate::tool_error::ToolError;
use serde_json::Value;

pub(crate) struct ToolParameters;

impl ToolParameters {
    pub(crate) fn required<'a>(args: &'a Value, name: &str) -> Result<&'a str, ToolError> {
        args.get(name)
            .and_then(Value::as_str)
            .ok_or_else(|| ToolError::denied(format!("{name} must be a string")))
    }
    pub(crate) fn optional<'a>(
        args: &'a Value,
        name: &str,
        fallback: &'a str,
    ) -> Result<&'a str, ToolError> {
        match args.get(name) {
            None => Ok(fallback),
            Some(value) => value
                .as_str()
                .ok_or_else(|| ToolError::denied(format!("{name} must be a string"))),
        }
    }
    pub(crate) fn timeout(args: &Value) -> Result<u64, ToolError> {
        match args.get("timeout_ms") {
            None => Ok(30_000),
            Some(value) => value
                .as_u64()
                .filter(|value| *value > 0 && *value <= 300_000)
                .ok_or_else(|| ToolError::denied("timeout_ms must be an integer in 1..300000")),
        }
    }

    /// 可选数值参数（TS 语义：`typeof === 'number'` 才采信，非数值实参一律忽略回缺省）。
    pub(crate) fn optional_number(args: &Value, name: &str) -> Result<Option<f64>, ToolError> {
        match args.get(name) {
            Some(Value::Number(value)) => Ok(value.as_f64()),
            _ => Ok(None),
        }
    }
}
