use crate::tool_error::ToolError;

pub(crate) struct ToolExecution {
    pub(crate) ok: bool,
    pub(crate) output: String,
    pub(crate) wrapped: bool,
    pub(crate) rejected: bool,
}

impl ToolExecution {
    pub(crate) fn success(output: String) -> Self {
        Self {
            ok: true,
            output,
            wrapped: false,
            rejected: false,
        }
    }
    pub(crate) fn failure(error: ToolError) -> Self {
        Self {
            ok: false,
            output: error.message,
            wrapped: false,
            rejected: error.rejected,
        }
    }
}
