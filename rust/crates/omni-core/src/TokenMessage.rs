use crate::{token_file::TokenFile, token_image::TokenImage};
use serde::Deserialize;
use serde_json::value::RawValue;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TokenMessage<'a> {
    #[serde(borrow)]
    pub(crate) content: &'a RawValue,
    #[serde(borrow)]
    pub(crate) reasoning_content: Option<&'a RawValue>,
    #[serde(borrow)]
    pub(crate) tool_calls: Option<&'a RawValue>,
    #[serde(borrow)]
    pub(crate) images: Option<Vec<TokenImage<'a>>>,
    #[serde(borrow)]
    pub(crate) files: Option<Vec<TokenFile<'a>>>,
}
