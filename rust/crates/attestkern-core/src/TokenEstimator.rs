use crate::{
    json_text::JsonText, token_estimate_params::TokenEstimateParams, token_message::TokenMessage,
};
use serde_json::value::RawValue;

pub struct TokenEstimator {
    cjk: usize,
    other: usize,
    parts: usize,
}

impl TokenEstimator {
    pub fn estimate(params: &RawValue) -> Result<usize, String> {
        let input: TokenEstimateParams<'_> =
            serde_json::from_str(params.get()).map_err(|e| e.to_string())?;
        input.messages.iter().try_fold(0usize, |total, message| {
            total
                .checked_add(Self::message(message)?)
                .ok_or_else(|| "token count overflow".into())
        })
    }

    pub fn text(text: &str) -> usize {
        let mut counter = Self::new();
        for unit in text.encode_utf16() {
            counter.unit(unit);
        }
        counter.total()
    }

    fn new() -> Self {
        Self {
            cjk: 0,
            other: 0,
            parts: 0,
        }
    }

    fn message(message: &TokenMessage<'_>) -> Result<usize, String> {
        let mut counter = Self::new();
        counter.string_part(message.content)?;
        if let Some(reasoning) = message.reasoning_content {
            if reasoning.get() != "\"\"" {
                counter.string_part(reasoning)?;
            }
        }
        if let Some(calls) = message.tool_calls {
            let list: Vec<&RawValue> =
                serde_json::from_str(calls.get()).map_err(|e| e.to_string())?;
            if !list.is_empty() {
                counter.json_part(calls);
            }
        }
        for image in message.images.as_deref().unwrap_or_default() {
            counter.separator();
            counter.optional_string(image.url)?;
            counter.unit(32);
            counter.optional_string(image.media_type)?;
        }
        for file in message.files.as_deref().unwrap_or_default() {
            counter.separator();
            counter.optional_string(file.name)?;
            counter.unit(32);
            counter.optional_string(file.media_type)?;
            counter.unit(32);
            counter.optional_string(file.url)?;
        }
        Ok(counter.total() + 4)
    }

    fn string_part(&mut self, text: &RawValue) -> Result<(), String> {
        self.separator();
        self.optional_string(Some(text))
    }

    fn optional_string(&mut self, text: Option<&RawValue>) -> Result<(), String> {
        if let Some(text) = text {
            JsonText::visit(text, |unit| self.unit(unit))?;
        }
        Ok(())
    }

    fn separator(&mut self) {
        if self.parts > 0 {
            self.unit(0);
        }
        self.parts += 1;
    }

    fn json_part(&mut self, value: &RawValue) {
        self.separator();
        let mut quoted = false;
        let mut escaped = false;
        for ch in value.get().chars() {
            if !quoted && ch.is_ascii_whitespace() {
                continue;
            }
            let mut units = [0u16; 2];
            for unit in ch.encode_utf16(&mut units) {
                self.unit(*unit);
            }
            if quoted && escaped {
                escaped = false;
            } else if quoted && ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                quoted = !quoted;
            }
        }
    }

    fn unit(&mut self, unit: u16) {
        if (0x4e00..=0x9fff).contains(&unit)
            || (0x3040..=0x30ff).contains(&unit)
            || (0xac00..=0xd7af).contains(&unit)
        {
            self.cjk += 1;
        } else {
            self.other += 1;
        }
    }

    fn total(&self) -> usize {
        self.cjk + self.other.div_ceil(4)
    }
}
