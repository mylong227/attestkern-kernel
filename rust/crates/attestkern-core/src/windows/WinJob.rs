use super::{win_error::WinError, win_handle::WinHandle};
use std::{
    mem::{size_of, zeroed},
    time::{Duration, Instant},
};
use windows_sys::Win32::{Foundation::HANDLE, System::JobObjects::*};

pub(crate) struct WinJob {
    handle: WinHandle,
    stopped: bool,
}
impl WinJob {
    pub(crate) fn create() -> Result<Self, String> {
        let job = Self {
            handle: WinHandle::owned(
                unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) },
                "create sandbox job",
            )?,
            stopped: false,
        };
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.BasicLimitInformation.ActiveProcessLimit = 64;
        limits.ProcessMemoryLimit = 512 * 1024 * 1024;
        if unsafe {
            SetInformationJobObject(
                job.handle.raw(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        } == 0
        {
            return Err(WinError::last("set sandbox process limits"));
        }
        Ok(job)
    }
    pub(crate) fn assign(&self, process: HANDLE) -> Result<(), String> {
        if self.stopped {
            return Err("sandbox job is closed".into());
        }
        if unsafe { AssignProcessToJobObject(self.handle.raw(), process) } == 0 {
            Err(WinError::last("assign restricted process to job"))
        } else {
            Ok(())
        }
    }
    pub(crate) fn stop(&mut self) -> Result<(), String> {
        if self.stopped {
            return Ok(());
        }
        if unsafe { TerminateJobObject(self.handle.raw(), 125) } == 0 {
            return Err(WinError::last("terminate sandbox process tree"));
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
            if unsafe {
                QueryInformationJobObject(
                    self.handle.raw(),
                    JobObjectBasicAccountingInformation,
                    (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                    std::ptr::null_mut(),
                )
            } == 0
            {
                return Err(WinError::last("inspect sandbox process tree"));
            }
            if accounting.ActiveProcesses == 0 {
                self.stopped = true;
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err("sandbox process-tree termination deadline exceeded".into());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
impl Drop for WinJob {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
