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
    /// 超时钳制（R34，TS clamp 口径）：范围外取值**钳到界内**而非拒绝——1_000 下限、
    /// 300_000 上限（原生沙箱硬上限；非法类型仍拒）。
    pub(crate) fn timeout(args: &Value) -> Result<u64, ToolError> {
        const MIN: u64 = 1_000;
        const MAX: u64 = 300_000;
        match args.get("timeout_ms") {
            None => Ok(30_000),
            Some(value) => {
                let raw = value
                    .as_u64()
                    .ok_or_else(|| ToolError::denied("timeout_ms must be an integer in 1..300000"))?;
                Ok(raw.clamp(MIN, MAX))
            }
        }
    }

    /// 宽容字符串强转（TS `String(value ?? '')` 口径）：null/缺省 ⇒ None（调用方落缺省），
    /// 数字/布尔转文本（P2-7）。
    pub(crate) fn coerced(args: &Value, name: &str) -> Result<Option<String>, ToolError> {
        match args.get(name) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(value)) => Ok(Some(value.clone())),
            Some(Value::Number(value)) => Ok(Some(value.to_string())),
            Some(Value::Bool(value)) => Ok(Some(value.to_string())),
            Some(Value::Array(_)) | Some(Value::Object(_)) => {
                Err(ToolError::denied(format!("{name} must be a string")))
            }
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
