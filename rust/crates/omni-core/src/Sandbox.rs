use crate::policy::{DANGEROUS_FLAG_SETS, DANGEROUS_PATTERNS};

pub struct Sandbox;

impl Sandbox {
    pub fn check_command(command: &str) -> Result<(), String> {
        if command.trim().is_empty() || command.len() > 65_536 || command.contains('\0') {
            return Err("invalid or oversized command".into());
        }
        let normalized = command.to_ascii_lowercase().replace(['\'', '"'], "");
        for pattern in DANGEROUS_PATTERNS {
            let pattern = pattern.to_ascii_lowercase().replace(['\'', '"'], "");
            if Self::pattern_matches(&normalized, &pattern) {
                return Err(format!("dangerous command denied: {pattern}"));
            }
        }
        for variant in [normalized.clone(), normalized.replace('\\', "")] {
            let words: Vec<&str> = variant
                .split(|ch: char| ch.is_whitespace() || ";&|()".contains(ch))
                .filter(|word| !word.is_empty())
                .collect();
            for (name, groups) in DANGEROUS_FLAG_SETS {
                if words.iter().any(|word| Self::path_contains(word, name))
                    && groups
                        .iter()
                        .all(|aliases| aliases.iter().any(|flag| Self::flag_present(&words, flag)))
                {
                    return Err(format!("dangerous flag combination denied: {name}"));
                }
            }
        }
        Ok(())
    }

    fn pattern_matches(command: &str, pattern: &str) -> bool {
        command.match_indices(pattern).any(|(index, _)| {
            index == 0
                || !command[..index]
                    .chars()
                    .next_back()
                    .is_some_and(|ch| ch.is_alphanumeric() || ch == '_')
        })
    }

    fn path_contains(path: &str, command: &str) -> bool {
        path.rsplit(['/', '\\', ':'])
            .next()
            .unwrap_or_default()
            .trim_end_matches(".exe")
            .eq_ignore_ascii_case(command)
    }

    fn flag_present(words: &[&str], flag: &str) -> bool {
        words.iter().any(|word| {
            word.eq_ignore_ascii_case(flag)
                || (flag.len() == 2
                    && flag.starts_with('-')
                    && word.starts_with('-')
                    && !word.starts_with("--")
                    && word[1..].contains(flag[1..].chars().next().unwrap()))
        })
    }
}
