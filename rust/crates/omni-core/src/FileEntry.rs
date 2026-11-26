use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct FileEntry {
    pub(crate) name: String,
    pub(crate) size: u64,
    #[serde(rename = "type")]
    pub(crate) kind: &'static str,
}
