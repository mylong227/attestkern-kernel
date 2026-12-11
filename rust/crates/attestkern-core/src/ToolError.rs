#[derive(Debug)]
pub(crate) struct ToolError {
    pub(crate) message: String,
    pub(crate) rejected: bool,
    /// 部分输出（R34）：超时/截断/非零退出时已产生的 stdout+stderr——TS `exitFailure`
    /// 保留 partial output 供模型纠错，载体对齐后 shell 对等才有前提。
    pub(crate) output: Option<String>,
}

impl ToolError {
    pub(crate) fn denied(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: true,
            output: None,
        }
    }

    /// 业务拒绝 + 部分输出（R34：shell 超时/截断/非零退出的 TS exitFailure 对齐面）。
    pub(crate) fn denied_with_output(
        message: impl Into<String>,
        output: impl Into<String>,
    ) -> Self {
        Self {
            message: message.into(),
            rejected: true,
            output: Some(output.into()),
        }
    }
    pub(crate) fn failed(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: false,
            output: None,
        }
    }
    pub(crate) fn io(error: std::io::Error) -> Self {
        Self {
            rejected: error.kind() == std::io::ErrorKind::PermissionDenied,
            message: error.to_string(),
            output: None,
        }
    }
}
