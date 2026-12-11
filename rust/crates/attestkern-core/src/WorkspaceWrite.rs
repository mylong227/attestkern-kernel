use crate::tool_error::ToolError;
use cap_std::fs::{Dir, OpenOptions};
use std::{
    io::Write,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT: AtomicU64 = AtomicU64::new(0);

pub(crate) struct WorkspaceWrite<'a> {
    directory: &'a Dir,
    temporary: String,
    committed: bool,
}

impl<'a> WorkspaceWrite<'a> {
    pub(crate) fn run(
        directory: &'a Dir,
        destination: &Path,
        content: &[u8],
    ) -> Result<(), ToolError> {
        let mut temporary = Self {
            directory,
            temporary: String::new(),
            committed: false,
        };
        let permissions = match directory.symlink_metadata(destination) {
            Ok(metadata) if metadata.file_type().is_file() => Some(metadata.permissions()),
            Ok(_) => return Err(ToolError::denied("destination must be a regular file")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(ToolError::io(error)),
        };
        #[cfg(windows)]
        if permissions.is_some() {
            return Self::overwrite_existing(directory, destination, content);
        }
        let mut file = temporary.create()?;
        if let Some(permissions) = permissions {
            file.set_permissions(permissions).map_err(ToolError::io)?;
        }
        file.write_all(content).map_err(ToolError::io)?;
        file.sync_all().map_err(ToolError::io)?;
        drop(file);
        directory
            .rename(&temporary.temporary, directory, destination)
            .map_err(ToolError::io)?;
        temporary.committed = true;
        Ok(())
    }

    #[cfg(windows)]
    fn overwrite_existing(
        directory: &Dir,
        destination: &Path,
        content: &[u8],
    ) -> Result<(), ToolError> {
        let mut options = OpenOptions::new();
        options.write(true).truncate(true);
        let mut file = directory
            .open_with(destination, &options)
            .map_err(ToolError::io)?;
        file.write_all(content).map_err(ToolError::io)?;
        file.sync_all().map_err(ToolError::io)
    }

    fn create(&mut self) -> Result<cap_std::fs::File, ToolError> {
        for _ in 0..16 {
            self.temporary = format!(
                ".attestkern-write-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            );
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use cap_std::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            match self.directory.open_with(&self.temporary, &options) {
                Ok(file) => return Ok(file),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(ToolError::io(error)),
            }
        }
        Err(ToolError::failed("cannot create an atomic workspace write"))
    }
}

impl Drop for WorkspaceWrite<'_> {
    fn drop(&mut self) {
        if !self.committed && !self.temporary.is_empty() {
            let _ = self.directory.remove_file(&self.temporary);
        }
    }
}
