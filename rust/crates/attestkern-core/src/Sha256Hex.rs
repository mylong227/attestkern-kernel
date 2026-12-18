use sha2::{Digest, Sha256};

pub struct Sha256Hex;

impl Sha256Hex {
    pub fn digest(text: &str) -> String {
        let digest = Sha256::digest(text.as_bytes());
        Self::encode(digest.as_slice())
    }

    pub fn encode(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}
