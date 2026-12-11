# Rust native kernel

This is a new implementation of the existing string-in/string-out Node-API contract. It does not recover the deleted Rust repository. The TypeScript kernel remains the main implementation; native tool routing stays disabled until full tool parity is established.

Build from the kernel checkout with Rust stable and Node 22.14+:

```sh
# Set CARGO_TARGET_DIR to an external cache directory first.
npm run native:build
npm run native:check
cargo test --locked --manifest-path rust/Cargo.toml --workspace
```

The three crates provide the shared runtime (attestkern-core), a Node-API addon exporting only call (attestkern-napi), and the existing command-file sandbox CLI (attestkern-cli). Platform artifacts go to native/<platform>-<arch>/. Node-API symbols are resolved from the hosting Node process; no libnode DLL or third-party FFI runtime is required. GNU Windows builds need dlltool; MSVC builds need the Windows build tools.

The build compiles dangerous-commands.json and defaults/child-process-environment.json from this checkout. ATTESTKERN_KERNEL_SRC can point to an explicit kernel checkout. build.info returns the hashes of both sources, checked against the actual addon during native:check. Token tests compare 256 rich UTF-16 payloads with the TypeScript estimator, including escaped surrogates and tool arguments.

File tools use directory capabilities, reject parent traversal and external symlinks, and bound file sizes. Unix replacement uses an atomic sibling rename. Existing Windows files are overwritten in place to preserve their ACL; this is not crash-atomic. Session state is process-local, bounded and reset when the workspace changes.

Windows shell execution uses a WRITE_RESTRICTED token, a private desktop, an inherited-handle allowlist, a credential-free environment allowlist and a kill-on-close process job. Commands have time, memory, process-count and output limits. The CLI never retries an unsandboxed process. Workspace ACL changes are serialized and restored; the workspace-specific SID permits recovery after an abandoned launch.

This is ACL-based write restriction, not full host isolation. Windows initialization requires Everyone and logon-session compatibility SIDs; directories explicitly writable by those identities can remain writable outside the workspace. Host reads and network access remain available. Use the TypeScript container backend for strict filesystem/network isolation. On non-Windows platforms the addon supports the RPC/file/token interfaces, but native shell execution fails closed; use the TypeScript platform sandbox.

The executable checks cover an allowed workspace write, denial of a private outside write, removed secret environment variables, descendant termination on timeout and bounded output. These checks do not establish isolation for every possible host ACL.

Windows API references: [restricted tokens](https://learn.microsoft.com/en-us/windows/win32/secauthz/restricted-tokens), [CreateProcessAsUserW](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessasuserw), [upstream token compatibility rationale](https://github.com/openai/codex/blob/main/codex-rs/windows-sandbox-rs/src/token.rs). No upstream Rust code is vendored.

Framework-required entrypoints (lib.rs, main.rs, build.rs and #[test] functions) contain only wiring; runtime behavior lives in named structs and impl blocks. OUT_DIR policy constants are generated from shared JSON and must not contain hand-written business logic.

The Windows launcher initializes a hidden private console in UTF-8 before starting the command interpreter; real checks include Chinese output and paths containing spaces/non-ASCII characters.
