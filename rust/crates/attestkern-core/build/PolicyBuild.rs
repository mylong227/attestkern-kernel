use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

pub struct PolicyBuild;

impl PolicyBuild {
    pub fn run() {
        println!("cargo:rerun-if-env-changed=ATTESTKERN_KERNEL_SRC");
        let source = Self::source();
        println!("cargo:rerun-if-changed={}", source.display());
        let rule_text = fs::read_to_string(&source).expect("read shared command rules");
        let document: Value = serde_json::from_str(&rule_text).expect("parse shared command rules");
        let environment = source
            .ancestors()
            .nth(5)
            .expect("kernel source root")
            .join("defaults/child-process-environment.json");
        println!("cargo:rerun-if-changed={}", environment.display());
        let environment_text =
            fs::read_to_string(environment).expect("read shared child environment");
        let names: Vec<String> =
            serde_json::from_str(&environment_text).expect("parse child environment names");
        assert!(
            !names.is_empty()
                && names
                    .iter()
                    .all(|name| name.chars().all(|ch| ch.is_ascii_uppercase() || ch == '_')),
            "invalid child environment names"
        );
        let mut generated = Self::generate(&document);
        generated.push_str(&format!(
            "#[cfg(windows)]\npub const ALLOWED_ENV: &[&str] = &{:?};\n",
            names
        ));
        generated.push_str(&format!(
            "pub const SOURCE_POLICY_SHA256: &str = {:?};\n",
            Self::hash(&rule_text)
        ));
        generated.push_str(&format!(
            "pub const CHILD_ENV_SHA256: &str = {:?};\n",
            Self::hash(&environment_text)
        ));
        let target = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
        fs::write(target.join("native_policy.rs"), generated)
            .expect("write compiled command rules");
    }

    fn source() -> PathBuf {
        let relative = "src/kernel/adapters/sandbox/dangerous-commands.json";
        if let Some(root) = env::var_os("ATTESTKERN_KERNEL_SRC") {
            let source = PathBuf::from(root).join(relative);
            assert!(
                source.is_file(),
                "ATTESTKERN_KERNEL_SRC does not contain command rules"
            );
            return source;
        }
        let manifest =
            PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("Cargo manifest directory"));
        let workspace = manifest
            .parent()
            .and_then(|p| p.parent())
            .expect("Rust workspace");
        let parent = workspace.parent().expect("workspace parent");
        [
            parent.join(relative),
            parent.join("attestkern-kernel").join(relative),
        ]
        .into_iter()
        .find(|p| p.is_file())
        .expect("kernel shared command rules are required")
    }

    fn generate(document: &Value) -> String {
        let patterns = document["patterns"]
            .as_array()
            .filter(|v| !v.is_empty())
            .expect("nonempty patterns");
        let mut output = String::from("pub const DANGEROUS_PATTERNS: &[&str] = &[\n");
        for pattern in patterns {
            output.push_str(&format!("{:?},\n", Self::text(pattern)));
        }
        output.push_str("];\npub const DANGEROUS_FLAG_SETS: &[(&str, &[&[&str]])] = &[\n");
        let flag_sets = document["flagSets"]
            .as_array()
            .filter(|v| !v.is_empty())
            .expect("nonempty flagSets");
        for rule in flag_sets {
            output.push_str(&format!("({:?}, &[", Self::text(&rule["command"])));
            let groups = rule["all"]
                .as_array()
                .filter(|v| !v.is_empty())
                .expect("nonempty flag groups");
            for group in groups {
                output.push_str("&[");
                for flag in group
                    .as_array()
                    .filter(|v| !v.is_empty())
                    .expect("nonempty flag aliases")
                {
                    output.push_str(&format!("{:?},", Self::text(flag)));
                }
                output.push_str("],");
            }
            output.push_str("]),\n");
        }
        output.push_str("];\n");
        output
    }

    fn hash(text: &str) -> String {
        Sha256::digest(text.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn text(value: &Value) -> &str {
        value
            .as_str()
            .filter(|v| !v.trim().is_empty())
            .expect("nonempty command-rule string")
    }
}
