use super::{
    captured_pipes::CapturedPipes, private_desktop::PrivateDesktop, restricted_sid::RestrictedSid,
    restricted_token::RestrictedToken, stream_capture::StreamCapture, win_job::WinJob,
    win_process::WinProcess, workspace_access::WorkspaceAccess, workspace_mutex::WorkspaceMutex,
};
use crate::process_output::ProcessOutput;
use std::{
    path::Path,
    time::{Duration, Instant},
};
pub(crate) struct WindowsSandbox;
impl WindowsSandbox {
    pub(crate) fn run(
        root: &Path,
        command: &str,
        timeout: Duration,
    ) -> Result<ProcessOutput, String> {
        let root = dunce::canonicalize(root).map_err(|e| e.to_string())?;
        if !root.is_dir() {
            return Err("sandbox workspace is not a directory".into());
        }
        let sid = RestrictedSid::create(&root)?;
        let _lock = WorkspaceMutex::lock(&sid, timeout.as_millis() as u32)?;
        let token = RestrictedToken::create(&sid)?;
        let mut access = WorkspaceAccess::grant(&root, &sid)?;
        let result = Self::execute(&root, command, timeout, &token, &sid);
        let restored = access.restore();
        restored?;
        result
    }
    fn execute(
        root: &Path,
        command: &str,
        timeout: Duration,
        token: &RestrictedToken,
        sid: &RestrictedSid,
    ) -> Result<ProcessOutput, String> {
        let desktop = PrivateDesktop::create(sid)?;
        let mut job = WinJob::create()?;
        let mut pipes = CapturedPipes::create()?;
        let process = WinProcess::spawn(root, command, token, &pipes, &desktop)?;
        process.resume(&job)?;
        let mut capture = StreamCapture::new(pipes.reader());
        let deadline = Instant::now() + timeout;
        let mut timed_out = false;
        loop {
            capture.drain()?;
            if process.exited()? {
                break;
            }
            if capture.truncated() {
                break;
            }
            if Instant::now() >= deadline {
                timed_out = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let exit_code = if process.exited()? {
            process.exit_code()?
        } else {
            124
        };
        job.stop()?;
        // All writers are gone; drain the bounded remainder without waiting on a reader thread.
        for _ in 0..17 {
            capture.drain()?;
            if capture.truncated() {
                break;
            }
        }
        let truncated = capture.truncated();
        Ok(ProcessOutput {
            output: capture.finish(),
            exit_code,
            timed_out,
            truncated,
        })
    }
}
