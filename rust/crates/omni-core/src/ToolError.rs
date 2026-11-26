#[derive(Debug)]
pub(crate) struct ToolError {
    pub(crate) message: String,
    pub(crate) rejected: bool,
}

impl ToolError {
    pub(crate) fn denied(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: true,
        }
    }
    pub(crate) fn failed(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: false,
        }
    }
    pub(crate) fn io(error: std::io::Error) -> Self {
        Self {
            rejected: error.kind() == std::io::ErrorKind::PermissionDenied,
            message: error.to_string(),
        }
    }
}
