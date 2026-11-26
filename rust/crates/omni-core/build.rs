#[path = "build/PolicyBuild.rs"]
mod policy_build;
fn main() {
    policy_build::PolicyBuild::run();
}
