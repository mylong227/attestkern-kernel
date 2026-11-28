use crate::tool_error::ToolError;

pub(crate) struct ToolExecution {
    pub(crate) ok: bool,
    pub(crate) output: String,
    pub(crate) wrapped: bool,
    pub(crate) rejected: bool,
    /// 失败文案与 output 分离（R34）：TS ToolResult 的 error 字段对齐面。
    pub(crate) error: Option<String>,
}

impl ToolExecution {
    pub(crate) fn success(output: String) -> Self {
        Self {
            ok: true,
            output,
            wrapped: false,
            rejected: false,
            error: None,
        }
    }
    pub(crate) fn failure(error: ToolError) -> Self {
        Self {
            // 语义分面：output = 部分输出（可能有），error = 失败文案（恒有）。
            ok: false,
            output: error.output.unwrap_or_default(),
            wrapped: false,
            rejected: error.rejected,
            error: Some(error.message),
        }
    }
}
