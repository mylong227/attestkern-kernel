use crate::{
    kernel_state::KernelState, rpc_request::RpcRequest, session_state::SessionState,
    tool_catalog::ToolCatalog, tool_dispatcher::ToolDispatcher, tool_parameters::ToolParameters,
    workspace_root::WorkspaceRoot, Sandbox, TokenEstimator,
};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{Mutex, OnceLock},
};

pub struct NativeRuntime;

impl NativeRuntime {
    pub fn call(request: &str) -> String {
        if request.len() > 64 * 1024 * 1024 {
            return json!({"ok":false,"error":"native request exceeds 64 MiB"}).to_string();
        }
        match std::panic::catch_unwind(|| Self::dispatch(request)) {
            Ok(Ok(value)) => value.to_string(),
            Ok(Err(error)) => json!({"ok":false,"error":error}).to_string(),
            Err(_) => {
                json!({"ok":false,"error":"native kernel aborted an invalid operation"}).to_string()
            }
        }
    }
    fn dispatch(input: &str) -> Result<Value, String> {
        let request: RpcRequest<'_> = serde_json::from_str(input).map_err(|e| e.to_string())?;
        if request.method.len() > 128 {
            return Err("method name exceeds 128 bytes".into());
        }
        if request.method == "ping" {
            return Ok(json!({"ok":true,"pong":true,"native":true}));
        }
        if request.method == "build.info" {
            return Ok(
                json!({"ok":true,"version":env!("CARGO_PKG_VERSION"),"policySha256":crate::policy::SOURCE_POLICY_SHA256,"childEnvSha256":crate::policy::CHILD_ENV_SHA256}),
            );
        }
        if request.method == "tools.list" {
            return Ok(json!({"ok":true,"tools":ToolCatalog::tools()}));
        }
        if request.method == "context.estimate" {
            let params = request.params.ok_or("missing estimate params")?;
            return Ok(json!({"ok":true,"tokens":TokenEstimator::estimate(params)?}));
        }
        // R36 文件调研底座：无状态 fs 扫描（显式 root 参数，不取内核状态锁——
        // 并行扫描不得串行化在 KernelState 互斥量之后）。
        if request.method == "fs.scan_tree" || request.method == "fs.search_paths"
            || request.method == "fs.walk_files"
        {
            let params = request.params.ok_or("missing fs scan params")?;
            let parsed: Value = serde_json::from_str(params.get()).map_err(|e| e.to_string())?;
            return match request.method.as_str() {
                "fs.scan_tree" => crate::fs_scan::FsScan::scan_tree(&parsed),
                "fs.search_paths" => crate::fs_scan::FsScan::search_paths(&parsed),
                _ => crate::fs_scan::FsScan::walk_files(&parsed),
            };
        }
        let params: Value = request
            .params
            .map(|raw| serde_json::from_str(raw.get()))
            .transpose()
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| json!({}));
        if !params.is_object() {
            return Err("params must be an object".into());
        }
        static STATE: OnceLock<Mutex<KernelState>> = OnceLock::new();
        let mut state = STATE
            .get_or_init(|| Mutex::new(KernelState::new()))
            .lock()
            .map_err(|_| "native state is unavailable")?;
        Self::state_call(&request.method, &params, &mut state)
    }
    fn state_call(method: &str, params: &Value, state: &mut KernelState) -> Result<Value, String> {
        match method {
            "root.get" => Ok(
                json!({"ok":true,"root":state.root.as_ref().ok_or("workspace is unavailable")?.path()}),
            ),
            "root.set" => Self::set_root(params, state),
            // R35：diff3 三方合并下沉（快准收敛调研唯一越线者：JS 20K 行 10.5ms/次）。
            "merge.three_way" => Ok(crate::three_way_merge::dispatch(params)),
            "context.render" => Ok(
                json!({"ok":true,"context":state.session.render(),"tokens":state.session.tokens()}),
            ),
            "session.ops" => Ok(json!({"ok":true,"ops":state.session.take_ops()})),
            "session.submit" => {
                Self::submit(params.get("submission").ok_or("missing submission")?, state)
            }
            "approval.check" => Self::approval(params),
            "tool_call" => Self::tool_call(params, state),
            _ => Err(format!("unknown method: {method}")),
        }
    }
    fn set_root(params: &Value, state: &mut KernelState) -> Result<Value, String> {
        let root = ToolParameters::required(params, "root").map_err(|e| e.message)?;
        if root.len() > 131_072 {
            return Err("workspace path is too long".into());
        }
        let workspace = WorkspaceRoot::open(Path::new(root)).map_err(|e| e.message)?;
        let changed = state
            .root
            .as_ref()
            .is_none_or(|old| old.path() != workspace.path());
        state.root = Some(workspace);
        if changed {
            state.session = SessionState::new();
        }
        Ok(json!({"ok":true,"root":state.root.as_ref().expect("root installed").path()}))
    }
    fn approval(params: &Value) -> Result<Value, String> {
        let name = Self::identifier(params, "name")?;
        let reason = if !ToolCatalog::contains(name) {
            Some("unknown tool".into())
        } else if name == "shell.run" {
            let args = params.get("args").ok_or("missing args")?;
            let command = ToolParameters::required(args, "command").map_err(|e| e.message)?;
            Sandbox::check_command(command).err()
        } else {
            None
        };
        let decision = match reason {
            Some(reason) => json!({"decision":"deny","reason":reason}),
            None => json!({"decision":"allow"}),
        };
        Ok(json!({"ok":true,"name":name,"decision":decision}))
    }
    fn tool_call(params: &Value, state: &mut KernelState) -> Result<Value, String> {
        if state.session.is_closed() {
            return Err("native session has shut down".into());
        }
        let name = Self::identifier(params, "name")?;
        let id = Self::identifier(params, "callId")?;
        let args = params.get("args").ok_or("missing tool args")?;
        let result = ToolDispatcher::run(state.root.as_ref(), name, args);
        state.session.record_tool(name, &result.output);
        let operations = vec![
            json!({"kind":"toolCall","callId":id,"name":name,"args":args}),
            json!({"kind":"toolResult","callId":id,"ok":result.ok,"output":result.output}),
        ];
        Ok(
            json!({
                "ok": result.ok,
                "output": result.output,
                "wrapped": result.wrapped,
                "rejected": result.rejected,
                // R34：失败文案与部分输出分离透出（TS ToolResult error/output 对齐面）。
                "error": result.error,
                "ops": operations
            }),
        )
    }
    fn submit(submission: &Value, state: &mut KernelState) -> Result<Value, String> {
        let kind = Self::identifier(submission, "kind")?;
        if state.session.is_closed() && kind != "shutdown" {
            return Err("native session has shut down".into());
        }
        let operations = match kind {
            "userInput" => {
                state
                    .session
                    .push_message("user", Self::text(submission)?)?;
                vec![
                    json!({"kind":"turnStarted"}),
                    json!({"kind":"turnCompleted"}),
                ]
            }
            "assistantMessage" => {
                let text = Self::text(submission)?;
                state.session.push_message("assistant", text)?;
                vec![json!({"kind":kind,"text":text})]
            }
            "reasoning" => {
                let text = Self::text(submission)?;
                state.session.push_reasoning(text)?;
                vec![json!({"kind":kind,"text":text})]
            }
            "toolCall" => {
                return Self::tool_call(submission, state)
                    .map(|reply| json!({"ok":true,"ops":reply["ops"]}))
            }
            "approvalReply" => {
                submission
                    .get("approved")
                    .and_then(Value::as_bool)
                    .ok_or("approved must be boolean")?;
                let id = Self::identifier(submission, "callId")?;
                vec![json!({"kind":"error","message":format!("无待裁决调用: {id}")})]
            }
            "compact" => {
                let before = state.session.tokens();
                state.session.compact();
                vec![
                    json!({"kind":"compacted","beforeTokens":before,"afterTokens":state.session.tokens()}),
                ]
            }
            "interrupt" => vec![json!({"kind":"turnCompleted"})],
            "shutdown" => {
                state.session.shutdown();
                Vec::new()
            }
            _ => return Err(format!("unknown submission kind: {kind}")),
        };
        state.session.enqueue(operations);
        Ok(json!({"ok":true,"ops":state.session.take_ops()}))
    }
    fn text(value: &Value) -> Result<&str, String> {
        ToolParameters::required(value, "text").map_err(|e| e.message)
    }
    fn identifier<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
        let text = ToolParameters::required(value, key).map_err(|e| e.message)?;
        if text.is_empty() || text.len() > 256 {
            return Err(format!("{key} must contain 1..256 bytes"));
        }
        Ok(text)
    }
}
