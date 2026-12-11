use serde_json::value::RawValue;

pub(crate) struct JsonText;

impl JsonText {
    pub(crate) fn visit(raw: &RawValue, mut accept: impl FnMut(u16)) -> Result<(), String> {
        let value = raw.get();
        if !value.starts_with('"') || !value.ends_with('"') {
            return Err("expected a JSON string".into());
        }
        let mut chars = value[1..value.len() - 1].chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                let escaped = chars.next().ok_or("incomplete JSON escape")?;
                let unit = match escaped {
                    '"' => 34,
                    '\\' => 92,
                    '/' => 47,
                    'b' => 8,
                    'f' => 12,
                    'n' => 10,
                    'r' => 13,
                    't' => 9,
                    'u' => {
                        let mut value = 0u16;
                        for _ in 0..4 {
                            value = value * 16
                                + chars
                                    .next()
                                    .and_then(|c| c.to_digit(16))
                                    .ok_or("invalid Unicode escape")?
                                    as u16;
                        }
                        value
                    }
                    _ => return Err("invalid JSON escape".into()),
                };
                accept(unit);
            } else {
                if ch < ' ' {
                    return Err("unescaped JSON control character".into());
                }
                let mut units = [0u16; 2];
                for unit in ch.encode_utf16(&mut units) {
                    accept(*unit);
                }
            }
        }
        Ok(())
    }
}
