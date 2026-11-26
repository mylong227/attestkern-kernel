use super::win_error::WinError;
use std::{fs::File, io::Read, os::windows::io::AsRawHandle};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_BROKEN_PIPE},
    System::Pipes::PeekNamedPipe,
};
pub(crate) struct StreamCapture {
    reader: File,
    bytes: Vec<u8>,
    truncated: bool,
}
impl StreamCapture {
    const LIMIT: usize = 1024 * 1024;
    pub(crate) fn new(reader: File) -> Self {
        Self {
            reader,
            bytes: Vec::new(),
            truncated: false,
        }
    }
    pub(crate) fn drain(&mut self) -> Result<(), String> {
        // Only this reader consumes the pipe, so a read of the peeked byte count cannot block.
        let mut budget = 64 * 1024;
        while budget > 0 {
            let mut available = 0;
            let result = unsafe {
                PeekNamedPipe(
                    self.reader.as_raw_handle(),
                    std::ptr::null_mut(),
                    0,
                    std::ptr::null_mut(),
                    &mut available,
                    std::ptr::null_mut(),
                )
            };
            if result == 0 {
                return if unsafe { GetLastError() } == ERROR_BROKEN_PIPE {
                    Ok(())
                } else {
                    Err(WinError::last("inspect sandbox output"))
                };
            }
            if available == 0 {
                break;
            }
            let count = (available as usize).min(budget).min(8192);
            let mut chunk = vec![0; count];
            let read = self.reader.read(&mut chunk).map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            let retained = read.min(Self::LIMIT - self.bytes.len());
            self.bytes.extend_from_slice(&chunk[..retained]);
            if retained < read {
                self.truncated = true;
                return Ok(());
            }
            budget -= read;
        }
        Ok(())
    }
    pub(crate) fn truncated(&self) -> bool {
        self.truncated
    }
    pub(crate) fn finish(self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }
}
