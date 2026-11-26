use serde::Deserialize;
use serde_json::value::RawValue;

#[derive(Deserialize)]
pub(crate) struct RpcRequest<'a> {
    pub(crate) method: String,
    #[serde(borrow)]
    pub(crate) params: Option<&'a RawValue>,
}
