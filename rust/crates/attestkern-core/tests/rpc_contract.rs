use attestkern_core::NativeRuntime;
use serde_json::{json, Value};
#[test]
fn rpc_workspace_and_session_contract() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let call = |method: &str, params: Value| -> Value {
        serde_json::from_str(&NativeRuntime::call(
            &json!({"method":method,"params":params}).to_string(),
        ))
        .unwrap()
    };
    assert_eq!(call("ping", json!({}))["pong"], true);
    assert_eq!(
        call("tools.list", json!({}))["tools"]
            .as_array()
            .unwrap()
            .len(),
        7
    );
    assert_eq!(call("root.set", json!({"root":root.path()}))["ok"], true);
    let tool = |name: &str, args: Value| {
        call(
            "tool_call",
            json!({"name":name,"args":args,"callId":"test"}),
        )
    };
    let first = tool(
        "fs.write_file",
        json!({"path":"inside.txt","content":"中文🦀"}),
    );
    assert_eq!(first["ok"], true, "{first}");
    assert_eq!(
        tool("fs.read_file", json!({"path":"inside.txt"}))["output"],
        "1→中文🦀
[inside.txt 共 1 行；本次返回 1-1]"
    );
    assert_eq!(
        tool(
            "fs.write_file",
            json!({"path":"inside.txt","content":"updated"})
        )["ok"],
        true
    );
    assert_eq!(
        std::fs::read_to_string(root.path().join("inside.txt")).unwrap(),
        "updated"
    );
    for path in [
        "../escape.txt".to_owned(),
        outside
            .path()
            .join("escape.txt")
            .to_string_lossy()
            .into_owned(),
    ] {
        assert_eq!(
            tool("fs.write_file", json!({"path":path,"content":"bad"}))["ok"],
            false
        );
        assert_eq!(tool("fs.read_file", json!({"path":path}))["ok"], false);
    }
    assert!(!outside.path().join("escape.txt").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::{symlink, PermissionsExt};
        std::fs::write(outside.path().join("secret"), "private").unwrap();
        symlink(outside.path(), root.path().join("link")).unwrap();
        assert_eq!(
            tool("fs.read_file", json!({"path":"link/secret"}))["ok"],
            false
        );
        assert_eq!(
            tool(
                "fs.write_file",
                json!({"path":"link/secret","content":"bad"})
            )["ok"],
            false
        );
        assert_eq!(
            std::fs::read_to_string(outside.path().join("secret")).unwrap(),
            "private"
        );
        assert_eq!(
            std::fs::metadata(root.path().join("inside.txt"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
    assert_eq!(
        tool("math.eval", json!({"expression":"2*(3+4)"}))["output"],
        "14"
    );
    assert_eq!(tool("math.eval", json!({"expression":"1/0"}))["ok"], false);
    assert_eq!(
        call("approval.check", json!({"name":"unknown"}))["decision"]["decision"],
        "deny"
    );
    assert_eq!(
        tool("shell.run", json!({"command":"rm --recursive --force /"}))["rejected"],
        true
    );
    assert_eq!(
        call(
            "session.submit",
            json!({"submission":{"kind":"userInput","text":"hello"}})
        )["ok"],
        true
    );
    assert!(call("context.render", json!({}))["context"]
        .as_str()
        .unwrap()
        .contains("user: hello"));
    assert_eq!(
        call(
            "session.submit",
            json!({"submission":{"kind":"approvalReply","callId":"x","approved":"yes"}})
        )["ok"],
        false
    );
    assert_eq!(
        call("session.submit", json!({"submission":{"kind":"shutdown"}}))["ok"],
        true
    );
    assert_eq!(tool("echo", json!({"text":"closed"}))["ok"], false);
    assert_eq!(
        serde_json::from_str::<Value>(&NativeRuntime::call("{broken")).unwrap()["ok"],
        false
    );
}
