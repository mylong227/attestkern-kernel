use super::{
    captured_pipes::CapturedPipes, child_environment::ChildEnvironment,
    private_desktop::PrivateDesktop, process_security::ProcessSecurity,
    restricted_token::RestrictedToken, startup_attributes::StartupAttributes,
    system_shell::SystemShell, wide_string::WideString, win_error::WinError, win_handle::WinHandle,
    win_job::WinJob,
};
use std::{
    mem::{size_of, zeroed},
    path::Path,
};
use windows_sys::Win32::{Foundation::*, System::Threading::*};
pub(crate) struct WinProcess {
    process: WinHandle,
    thread: WinHandle,
}
impl WinProcess {
    pub(crate) fn spawn(
        root: &Path,
        command: &str,
        token: &RestrictedToken,
        pipes: &CapturedPipes,
        desktop: &PrivateDesktop,
    ) -> Result<Self, String> {
        let shell = SystemShell::path()?;
        let application = WideString::new(shell.as_os_str())?;
        let directory = WideString::new(root.as_os_str())?;
        let line = format!(
            "\"{}\" /d /s /c \"chcp 65001 >nul & \"{}\" /d /s /c \"{}\"\"",
            shell.display(),
            shell.display(),
            command
        );
        let mut command: Vec<u16> = line.encode_utf16().chain(Some(0)).collect();
        if command.len() > 32767 {
            return Err("sandbox command exceeds Windows limit".into());
        }
        let mut environment = ChildEnvironment::build()?;
        let attributes = StartupAttributes::create(pipes)?;
        let security = ProcessSecurity::create(token.raw())?;
        let security_attributes = security.attributes();
        // SAFETY: Win32 POD structures are zero-initializable; all pointed-to storage lives through creation.
        let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        startup.StartupInfo.wShowWindow = 0;
        startup.StartupInfo.hStdInput = pipes.input();
        startup.StartupInfo.hStdOutput = pipes.output();
        startup.StartupInfo.hStdError = pipes.output();
        startup.lpAttributeList = attributes.list();
        startup.StartupInfo.lpDesktop = desktop.name().cast_mut();
        let mut info: PROCESS_INFORMATION = unsafe { zeroed() };
        let flags = CREATE_SUSPENDED
            | CREATE_UNICODE_ENVIRONMENT
            | EXTENDED_STARTUPINFO_PRESENT
            | CREATE_NEW_CONSOLE;
        let created = unsafe {
            CreateProcessAsUserW(
                token.raw(),
                application.as_ptr(),
                command.as_mut_ptr(),
                &security_attributes,
                &security_attributes,
                1,
                flags,
                environment.as_mut_ptr().cast(),
                directory.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            )
        };
        if created == 0 {
            return Err(WinError::last("start restricted process"));
        }
        Ok(Self {
            process: WinHandle::owned(info.hProcess, "open sandbox process")?,
            thread: WinHandle::owned(info.hThread, "open sandbox thread")?,
        })
    }
    pub(crate) fn resume(&self, job: &WinJob) -> Result<(), String> {
        job.assign(self.process.raw())?;
        // SAFETY: the owned suspended process thread is live and assigned to the job.
        if unsafe { ResumeThread(self.thread.raw()) } == u32::MAX {
            return Err(WinError::last("resume restricted process"));
        }
        Ok(())
    }
    pub(crate) fn exited(&self) -> Result<bool, String> {
        match unsafe { WaitForSingleObject(self.process.raw(), 0) } {
            WAIT_OBJECT_0 => Ok(true),
            WAIT_TIMEOUT => Ok(false),
            _ => Err(WinError::last("poll restricted process")),
        }
    }
    pub(crate) fn exit_code(&self) -> Result<u32, String> {
        let mut code = 0;
        if unsafe { GetExitCodeProcess(self.process.raw(), &mut code) } == 0 {
            return Err(WinError::last("read restricted exit code"));
        }
        Ok(code)
    }
}
impl Drop for WinProcess {
    fn drop(&mut self) {
        if !matches!(self.exited(), Ok(true)) {
            unsafe {
                TerminateProcess(self.process.raw(), 125);
                WaitForSingleObject(self.process.raw(), 2000);
            }
        }
    }
}
