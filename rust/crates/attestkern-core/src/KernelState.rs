use crate::{session_state::SessionState, workspace_root::WorkspaceRoot};

pub(crate) struct KernelState {
    pub(crate) root: Option<WorkspaceRoot>,
    pub(crate) session: SessionState,
}

impl KernelState {
    pub(crate) fn new() -> Self {
        let root = std::env::current_dir()
            .ok()
            .and_then(|path| WorkspaceRoot::open(&path).ok());
        Self {
            root,
            session: SessionState::new(),
        }
    }
}
