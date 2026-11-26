use crate::tool_error::ToolError;
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) struct Clock;

impl Clock {
    pub(crate) fn now() -> Result<String, ToolError> {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| format!("{}s", value.as_secs()))
            .map_err(|error| ToolError::failed(error.to_string()))
    }
}
