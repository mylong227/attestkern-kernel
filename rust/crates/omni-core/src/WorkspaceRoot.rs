use crate::{file_entry::FileEntry, tool_error::ToolError, workspace_write::WorkspaceWrite};
use cap_std::{ambient_authority, fs::Dir};
use std::{
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

pub(crate) struct WorkspaceRoot {
    path: PathBuf,
    directory: Dir,
}

impl WorkspaceRoot {
    pub(crate) fn open(path: &Path) -> Result<Self, ToolError> {
        if !path.is_absolute() {
            return Err(ToolError::denied("workspace root must be absolute"));
        }
        let path = dunce::canonicalize(path).map_err(ToolError::io)?;
        let directory = Dir::open_ambient_dir(&path, ambient_authority()).map_err(ToolError::io)?;
        Ok(Self { path, directory })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn read(&self, path: &str) -> Result<String, ToolError> {
        let relative = self.relative(path)?;
        let file = self.directory.open(relative).map_err(ToolError::io)?;
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(ToolError::io)?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(ToolError::denied("file exceeds 64 MiB"));
        }
        String::from_utf8(bytes).map_err(|e| ToolError::failed(e.to_string()))
    }

    pub(crate) fn write(&self, path: &str, content: &str) -> Result<(), ToolError> {
        if content.len() as u64 > MAX_FILE_BYTES {
            return Err(ToolError::denied("file exceeds 64 MiB"));
        }
        let relative = self.relative(path)?;
        let name = relative
            .file_name()
            .ok_or_else(|| ToolError::denied("missing destination filename"))?;
        let parent = relative
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let directory = self.directory.open_dir(parent).map_err(ToolError::io)?;
        if let Ok(metadata) = directory.symlink_metadata(name) {
            if metadata.file_type().is_symlink() {
                return Err(ToolError::denied("writing through a symlink is denied"));
            }
        }
        WorkspaceWrite::run(&directory, Path::new(name), content.as_bytes())
    }

    pub(crate) fn list(&self, path: &str) -> Result<String, ToolError> {
        let relative = self.relative(path)?;
        let mut output = Vec::new();
        for item in self.directory.read_dir(relative).map_err(ToolError::io)? {
            let item = item.map_err(ToolError::io)?;
            let kind = item.file_type().map_err(ToolError::io)?;
            let (kind, size) = if kind.is_symlink() {
                ("symlink", 0)
            } else if kind.is_dir() {
                ("dir", 0)
            } else {
                ("file", item.metadata().map_err(ToolError::io)?.len())
            };
            output.push(FileEntry {
                name: item.file_name().to_string_lossy().into_owned(),
                size,
                kind,
            });
            if output.len() > 100_000 {
                return Err(ToolError::denied("directory entry limit exceeded"));
            }
        }
        output.sort_by(|a, b| a.name.cmp(&b.name));
        serde_json::to_string(&output).map_err(|e| ToolError::failed(e.to_string()))
    }

    fn relative(&self, path: &str) -> Result<PathBuf, ToolError> {
        if path.contains('\0') {
            return Err(ToolError::denied("NUL in workspace path"));
        }
        let input = Path::new(path);
        let relative = if input.is_absolute() {
            input
                .strip_prefix(&self.path)
                .map_err(|_| ToolError::denied("path is outside workspace"))?
        } else {
            input
        };
        if relative.components().any(|part| {
            matches!(
                part,
                Component::ParentDir | Component::Prefix(_) | Component::RootDir
            )
        }) {
            return Err(ToolError::denied("path is outside workspace"));
        }
        if relative.as_os_str().is_empty() {
            return Ok(PathBuf::from("."));
        }
        Ok(relative.to_path_buf())
    }
}
