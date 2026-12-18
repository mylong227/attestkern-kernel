#[path = "build/PolicyBuild.rs"]
mod policy_build;
#[path = "src/Sha256Hex.rs"]
mod sha256_hex;
fn main() {
    policy_build::PolicyBuild::run();
}
