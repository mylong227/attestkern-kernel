use crate::{workspace_root::WorkspaceRoot, NativeRuntime, NativeShell};
use std::{path::PathBuf, time::Duration};
pub struct NativeCli;
impl NativeCli {
    pub fn run() -> i32 {
        match Self::dispatch(std::env::args().skip(1).collect()) {
            Ok(code) => code,
            Err(error) => {
                eprintln!("{error}");
                125
            }
        }
    }
    fn dispatch(args: Vec<String>) -> Result<i32, String> {
        if args == ["--version"] {
            println!("omni-cli {}", env!("CARGO_PKG_VERSION"));
            return Ok(0);
        }
        if args == ["--help"] || args.is_empty() {
            println!("omni-cli sandbox run --workspace ROOT --command-file FILE [--timeout-ms N]\nomni-cli rpc JSON");
            return Ok(0);
        }
        if args.len() == 2 && args[0] == "rpc" {
            println!("{}", NativeRuntime::call(&args[1]));
            return Ok(0);
        }
        if args.len() < 6 || args[..2] != ["sandbox", "run"] {
            return Err("invalid native CLI command; use --help".into());
        }
        let mut workspace = None;
        let mut command_file = None;
        let mut timeout = 30000;
        for pair in args[2..].chunks(2) {
            if pair.len() != 2 {
                return Err("missing CLI option value".into());
            }
            match pair[0].as_str() {
                "--workspace" if workspace.is_none() => workspace = Some(PathBuf::from(&pair[1])),
                "--command-file" if command_file.is_none() => {
                    command_file = Some(PathBuf::from(&pair[1]))
                }
                "--timeout-ms" => {
                    timeout = pair[1].parse::<u64>().map_err(|_| "invalid timeout")?
                }
                _ => return Err(format!("unknown or duplicate option: {}", pair[0])),
            }
        }
        let original_root = workspace.ok_or("missing workspace")?;
        let workspace = WorkspaceRoot::open(&original_root).map_err(|e| e.message)?;
        let file = command_file.ok_or("missing command file")?;
        let relative_file = file.strip_prefix(&original_root).unwrap_or(&file);
        let command = workspace
            .read_raw(&relative_file.to_string_lossy())
            .map_err(|e| e.message)?;
        let result =
            NativeShell::isolated(workspace.path(), &command, Duration::from_millis(timeout))?;
        print!("{}", result.output);
        if result.timed_out {
            eprintln!("sandbox command timed out");
            return Ok(124);
        }
        if result.truncated {
            eprintln!("sandbox output exceeded 1 MiB");
            return Ok(125);
        }
        if result.exit_code > i32::MAX as u32 {
            eprintln!(
                "sandbox process failed during initialization (Windows status 0x{:08x})",
                result.exit_code
            );
            return Ok(125);
        }
        Ok(result.exit_code as i32)
    }
}
