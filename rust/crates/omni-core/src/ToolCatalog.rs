use serde_json::Value;
use std::sync::OnceLock;

pub(crate) struct ToolCatalog;

impl ToolCatalog {
    pub(crate) fn tools() -> &'static Value {
        static TOOLS: OnceLock<Value> = OnceLock::new();
        TOOLS.get_or_init(|| {
            serde_json::from_str(include_str!("catalog.json"))
                .expect("compiled native tool catalog")
        })
    }
    pub(crate) fn contains(name: &str) -> bool {
        Self::tools()
            .as_array()
            .expect("native catalog array")
            .iter()
            .any(|tool| tool["name"] == name)
    }
}
