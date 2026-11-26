use crate::token_message::TokenMessage;
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct TokenEstimateParams<'a> {
    #[serde(borrow)]
    pub(crate) messages: Vec<TokenMessage<'a>>,
}
