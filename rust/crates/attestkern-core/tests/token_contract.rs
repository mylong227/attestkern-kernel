use attestkern_core::TokenEstimator;
use serde_json::value::RawValue;

#[test]
fn utf16_messages_and_binary_envelopes_match_the_wire_contract() {
    let source = r#"{"messages":[{"content":"abc中😀\ud800","reasoningContent":"思考","toolCalls":[{"id":"1","arguments":{"n":100000000000000000000,"x":"\ud800"}}],"images":[{"url":"x","mediaType":"image/png","data":"ignored binary"}],"files":[{"name":"f","url":"z","mediaType":"text/plain","data":"ignored"}]}]}"#;
    let raw: &RawValue = serde_json::from_str(source).unwrap();
    assert_eq!(TokenEstimator::estimate(raw).unwrap(), 32);
    let empty: &RawValue = serde_json::from_str(r#"{"messages":[{"content":""}]}"#).unwrap();
    assert_eq!(TokenEstimator::estimate(empty).unwrap(), 4);
    let malformed: &RawValue = serde_json::from_str(r#"{"messages":[{"content":42}]}"#).unwrap();
    assert!(TokenEstimator::estimate(malformed).is_err());
}
