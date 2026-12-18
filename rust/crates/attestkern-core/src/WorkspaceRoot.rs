use crate::{tool_error::ToolError, workspace_write::WorkspaceWrite};
use cap_std::{ambient_authority, fs::Dir};
use std::{
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// 行窗口缺省/上限（与 TS `FileLineWindow` 逐值镜像：PLAN-2026-11-M R10 逐字节对等）。
const DEFAULT_LINES: usize = 2000;
const MAX_LINES: usize = 5000;
/// 单次窗口字节预算（512 KiB，与 TS `MAX_WINDOW_BYTES` 同值）。
const MAX_WINDOW_BYTES: usize = 512 * 1024;
const MIB: f64 = 1_048_576.0;

pub(crate) struct WorkspaceRoot {
    path: PathBuf,
    /// 原始根串（TS 错误文案内插的是宿主传入形态，P2-10：显示与 TS 同源）。
    display: String,
    directory: Dir,
}

/// 逐组件符号链接拒绝（P0-2，审查修复）：TS WorkspaceGuard 对整条路径做 realpath
/// 展开并拒逃逸；cap-std 的 metadata/open 默认跟随链接——逐前缀 lstat 拒 symlink
/// （junction 同判），否则工作区内指向根外的链接即可读写越界。
fn reject_symlink_components(directory: &Dir, relative: &Path) -> Result<(), ToolError> {
    let mut prefix = PathBuf::new();
    for component in relative.components() {
        prefix.push(component.as_os_str());
        if let Ok(metadata) = directory.symlink_metadata(&prefix) {
            if metadata.file_type().is_symlink() {
                return Err(ToolError::denied(format!(
                    "路径包含符号链接/junction，已拒绝（工作区边界守卫）：{}",
                    prefix.to_string_lossy()
                )));
            }
        } else {
            // 前缀不存在：后续组件也不可能存在，直接返回（ENOENT 交给调用方映射）。
            return Ok(());
        }
    }
    Ok(())
}

/// 行窗口切片结果（TS `LineWindowResult` 的字段面）。
pub(crate) struct LineWindow {
    pub(crate) text: String,
    pub(crate) start_line: usize,
    pub(crate) end_line: usize,
    pub(crate) total_lines: usize,
    pub(crate) truncated: bool,
    pub(crate) past_end: bool,
}

impl WorkspaceRoot {
    pub(crate) fn open(path: &Path) -> Result<Self, ToolError> {
        if !path.is_absolute() {
            return Err(ToolError::denied("workspace root must be absolute"));
        }
        let display = path.to_string_lossy().into_owned();
        let path = dunce::canonicalize(path).map_err(ToolError::io)?;
        let directory = Dir::open_ambient_dir(&path, ambient_authority()).map_err(ToolError::io)?;
        Ok(Self {
            path,
            display,
            directory,
        })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// 工作区根的显示形态（TS 错误文案里内插的是宿主传入的原始根串，P2-10）。
    fn root_display(&self) -> String {
        self.display.clone()
    }

    /// `fs.read_file`：TS `ReadFileTool.handle` 的逐字节镜像（stat → 上限 → 嗅探 → 行窗口 → 脚注）。
    pub(crate) fn read(
        &self,
        path: &str,
        offset: Option<f64>,
        limit: Option<f64>,
        numbered: bool,
    ) -> Result<String, ToolError> {
        let relative = self.relative(path).map_err(|_| self.outside_read(path))?;
        reject_symlink_components(&self.directory, &relative)?;
        let display = path.to_string();
        let metadata = self
            .directory
            .metadata(&relative)
            .map_err(|error| Self::read_io_error(&display, error))?;
        if !metadata.is_file() {
            return Err(ToolError::denied(format!(
                "不是常规文件: {}（目录/设备等请用 list_dir / shell）",
                display
            )));
        }
        if metadata.len() > MAX_FILE_BYTES {
            return Err(Self::oversize_error(&display, metadata.len()));
        }
        let file = self
            .directory
            .open(&relative)
            .map_err(|error| Self::read_io_error(&display, error))?;
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| Self::read_io_error(&display, error))?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(Self::oversize_error(&display, bytes.len() as u64));
        }
        let content = String::from_utf8_lossy(&bytes).into_owned();
        // P2-9（审查修复）：TS 对解码后字符串取前 8192 个 UTF-16 码元重编码嗅探——
        // 等价口径 = 前 8192 个码元中含 U+0000（UTF-8 的 0x00 字节只来自 NUL 码元）。
        if content
            .chars()
            .take(8 * 1024)
            .any(|character: char| character == '\0')
        {
            return Err(ToolError::denied(format!(
                "疑似二进制文件: {}（前 8 KiB 含 NUL 字节）。图片请用 view_image；确需查看内容请用 shell（如 file/hexdump/strings）。",
                display
            )));
        }
        let window = Self::slice_window(&content, offset.unwrap_or(1.0), limit, numbered);
        if window.past_end {
            return Err(ToolError::denied(format!(
                "offset={} 已越过文件末尾（{} 共 {} 行）",
                Self::offset_display(offset),
                display,
                window.total_lines
            )));
        }
        Ok(Self::render_read(&display, &window))
    }

    /// 原始字节读取（CLI 命令文件用；不带工具格式化/脚注，不做事业级失败映射）。
    pub(crate) fn read_raw(&self, path: &str) -> Result<String, ToolError> {
        let relative = self
            .relative(path)
            .map_err(|_| ToolError::denied("path is outside workspace"))?;
        let file = self.directory.open(&relative).map_err(ToolError::io)?;
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES)
            .read_to_end(&mut bytes)
            .map_err(ToolError::io)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    /// `fs.write_file`：TS 成功文案（`已写入 <相对路径>` / 无变化跳写）+ `.bak` + 父目录创建。
    /// 会话基线冲突保护是 TS 侧会话语义，由 `NativeBackend` 写前预检补齐（native 路径无会话态）。
    pub(crate) fn write(&self, path: &str, content: &str) -> Result<String, ToolError> {
        if content.len() as u64 > MAX_FILE_BYTES {
            return Err(ToolError::denied("file exceeds 64 MiB"));
        }
        let relative = self.relative(path).map_err(|_| {
            ToolError::denied(format!(
                "路径越界: \"{}\" 不在工作区内。工作区根目录为 {}，请改用相对此根目录的路径（例如 examples/plugins/demo-string/index.js）",
                path,
                self.root_display()
            ))
        })?;
        let name = relative
            .file_name()
            .ok_or_else(|| ToolError::denied("missing destination filename"))?;
        let parent = relative
            .parent()
            .filter(|part| !part.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        reject_symlink_components(&self.directory, &relative)?;
        let directory = self.directory.open_dir(parent).map_err(ToolError::io)?;
        if let Ok(metadata) = directory.symlink_metadata(name) {
            if metadata.file_type().is_symlink() {
                return Err(ToolError::denied("writing through a symlink is denied"));
            }
        }
        // 无变化跳写（TS：内容与磁盘现状逐字节相同 ⇒ ok=true 且不写盘、不生成 .bak）。
        let mut existing = Vec::new();
        let has_existing = match directory.open(name) {
            Ok(mut file) => {
                file.read_to_end(&mut existing).map_err(ToolError::io)?;
                true
            }
            Err(_) => false,
        };
        if has_existing && existing == content.as_bytes() {
            return Ok(format!(
                "无变化: {} 内容与本会话读取到的现状逐字节相同，未写盘、未生成 .bak。",
                path
            ));
        }
        // 父目录逐级创建（TS AtomicFileWriter 对 .bak 与正文都 mkdir -p）。
        if parent != Path::new(".") {
            let absolute_parent = self.path.join(parent);
            std::fs::create_dir_all(&absolute_parent).map_err(ToolError::io)?;
        }
        if has_existing {
            let mut bak_name = name.to_os_string();
            bak_name.push(".bak");
            let bak_relative = parent.join(PathBuf::from(&bak_name));
            reject_symlink_components(&self.directory, &bak_relative)?;
            if let Ok(metadata) = directory.symlink_metadata(&bak_name) {
                if metadata.file_type().is_symlink() {
                    return Err(ToolError::denied(
                        "路径包含符号链接/junction，已拒绝（工作区边界守卫）",
                    ));
                }
            }
            directory
                .write(PathBuf::from(bak_name).as_path(), existing.as_slice())
                .map_err(ToolError::io)?;
        }
        WorkspaceWrite::run(&directory, Path::new(name), content.as_bytes())?;
        Ok(format!("已写入 {}", path))
    }

    /// `fs.list_dir`：按文件名的 UTF-16 码元排序，与 TS 字符串比较一致。
    pub(crate) fn list(&self, path: &str) -> Result<String, ToolError> {
        let relative = self
            .relative(path)
            .map_err(|_| ToolError::denied(format!("路径越界: {}", path)))?;
        reject_symlink_components(&self.directory, &relative)?;
        let mut entries = Vec::new();
        for item in self.directory.read_dir(&relative).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                ToolError::denied(format!(
                    "目录不存在: {}（工作区根：{}）。可用 list_dir 查看上级目录，或用 glob 按路径查找；注意大小写与路径分隔符。",
                    path,
                    self.root_display()
                ))
            } else {
                ToolError::io(error)
            }
        })? {
            let item = item.map_err(ToolError::io)?;
            let kind = item.file_type().map_err(ToolError::io)?;
            // TS `entry.isDirectory()`：symlink 归 [f]。
            let tag = if kind.is_dir() && !kind.is_symlink() { "[d]" } else { "[f]" };
            entries.push((item.file_name().to_string_lossy().into_owned(), tag));
        }
        entries.sort_unstable_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
        let lines: Vec<_> = entries
            .into_iter()
            .map(|(name, tag)| format!("{} {}", tag, name))
            .collect();
        Ok(lines.join("\n"))
    }

    /// 行窗口切片（TS `FileLineWindow.slice` 的逐行镜像：offset/limit 钳制、512 KiB 字节预算、
    /// 首行码点裁剪、行号右对齐 `行号→内容`）。
    fn slice_window(
        content: &str,
        offset_raw: f64,
        limit_raw: Option<f64>,
        numbered: bool,
    ) -> LineWindow {
        let lines: Vec<&str> = if content.is_empty() {
            Vec::new()
        } else {
            content.split('\n').collect()
        };
        let total_lines = lines.len();
        let offset = if !offset_raw.is_finite() {
            // P2-8：±Infinity 按饱和 usize 走判定（正无穷 ⇒ pastEnd；负无穷经 max(1) 归 1）。
            if offset_raw > 0.0 {
                usize::MAX
            } else {
                1
            }
        } else {
            ((offset_raw.max(1.0)).floor() as i64).max(1) as usize
        };
        let limit = match limit_raw {
            None => DEFAULT_LINES,
            Some(value) if !value.is_finite() => DEFAULT_LINES,
            Some(value) => {
                let floored = value.floor() as i64;
                if floored < 1 {
                    1
                } else {
                    (floored as usize).min(MAX_LINES)
                }
            }
        };
        if offset > total_lines.max(1) {
            return LineWindow {
                text: String::new(),
                start_line: offset,
                end_line: offset - 1,
                total_lines,
                truncated: false,
                past_end: true,
            };
        }
        let start_index = offset - 1;
        let end_index = (start_index + limit).min(total_lines);
        let slice = &lines[start_index..end_index];
        let mut budgeted: Vec<String> = Vec::new();
        let mut bytes = 0usize;
        let mut byte_truncated = false;
        for (index, line) in slice.iter().enumerate() {
            let line_bytes = line.len() + 1;
            if bytes + line_bytes > MAX_WINDOW_BYTES && !budgeted.is_empty() {
                byte_truncated = true;
                break;
            }
            if bytes + line_bytes > MAX_WINDOW_BYTES && budgeted.is_empty() && index == 0 {
                budgeted.push(Self::clip_to_byte_budget(line, MAX_WINDOW_BYTES));
                byte_truncated = true;
                break;
            }
            budgeted.push((*line).to_string());
            bytes += line_bytes;
        }
        let end_line = offset - 1 + budgeted.len();
        let text = if numbered {
            Self::number(&budgeted, offset)
        } else {
            budgeted.join("\n")
        };
        let marker = if byte_truncated {
            format!(
                "\n…[窗口因字节预算（{} KiB）截断，已返回 {}/{} 行；请用 offset 继续分页或用 grep 定位]",
                MAX_WINDOW_BYTES / 1024,
                budgeted.len(),
                slice.len()
            )
        } else {
            String::new()
        };
        LineWindow {
            text: format!("{text}{marker}"),
            start_line: offset,
            end_line,
            total_lines,
            truncated: byte_truncated || end_index < total_lines,
            past_end: false,
        }
    }

    /// 单行按码点裁剪到字节预算（不拆代理对），尾部带显式标记（TS `clipToByteBudget`）。
    fn clip_to_byte_budget(line: &str, max_bytes: usize) -> String {
        let mut bytes = 0usize;
        let mut out = String::new();
        for character in line.chars() {
            let mut buf = [0u8; 4];
            let width = character.encode_utf8(&mut buf).len();
            if bytes + width > max_bytes {
                return format!("{out}…[本行已截断]");
            }
            bytes += width;
            out.push(character);
        }
        out
    }

    /// 行号前缀（宽度按窗口尾部行号右对齐，TS `FileLineWindow.number`）。
    fn number(lines: &[String], start_line: usize) -> String {
        let width = (start_line + lines.len().saturating_sub(1))
            .to_string()
            .len();
        lines
            .iter()
            .enumerate()
            .map(|(index, line)| format!("{:>width$}→{}", start_line + index, line, width = width))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// 正文 + 定位脚注（TS `ReadFileTool.render`：空文件无换行；其余恒带脚注）。
    fn render_read(relative: &str, window: &LineWindow) -> String {
        if window.total_lines == 0 {
            return format!("{}[{} 是空文件（共 0 行）]", window.text, relative);
        }
        let more = if window.truncated {
            format!("；还有 {} 行未返回", window.total_lines - window.end_line)
        } else {
            String::new()
        };
        format!(
            "{}\n[{} 共 {} 行；本次返回 {}-{}{}]",
            window.text, relative, window.total_lines, window.start_line, window.end_line, more
        )
    }

    /// offset 的 TS 显示口径：整数显示整数值，Infinity/-Infinity 原样（P2-8）。
    fn offset_display(offset: Option<f64>) -> String {
        match offset {
            None => '1'.to_string(),
            Some(value) if !value.is_finite() => format!("{value}"),
            Some(value) => format!("{}", (value.max(1.0)).floor() as i64),
        }
    }

    fn oversize_error(relative: &str, size: u64) -> ToolError {
        ToolError::denied(format!(
            "文件过大: {} 共 {} MiB，超过读取上限 64 MiB。请改用 grep 定位关键内容，或用 shell（如 head/dd/split）按需取片段。",
            relative,
            ((size as f64) / MIB).round() as i64
        ))
    }

    fn read_io_error(relative: &str, error: std::io::Error) -> ToolError {
        if error.kind() == std::io::ErrorKind::NotFound {
            return ToolError::denied(format!(
                "文件不存在: {}（工作区内没有这个文件）。可用 list_dir 或 glob 确认实际文件名（注意大小写与扩展名）；若是新文件请先用 write_file 创建。",
                relative
            ));
        }
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            return ToolError::denied(format!(
                "无权限读取: {}（操作系统拒绝访问）。可尝试用 shell 确认文件属性。",
                relative
            ));
        }
        ToolError::io(error)
    }

    fn outside_read(&self, path: &str) -> ToolError {
        ToolError::denied(format!(
            "路径越界: \"{}\" 不在工作区内。工作区根目录为 {}，请改用相对此根目录的路径。",
            path,
            self.root_display()
        ))
    }

    fn relative(&self, path: &str) -> Result<PathBuf, ()> {
        if path.contains('\0') {
            // NUL 路径不在 TS 人话口径内（Node 会抛裸错误），保留原语义。
            return Err(());
        }
        let input = Path::new(path);
        let relative = if input.is_absolute() {
            input.strip_prefix(&self.path).map_err(|_| ())?
        } else {
            input
        };
        if relative.components().any(|part| {
            matches!(
                part,
                Component::ParentDir | Component::Prefix(_) | Component::RootDir
            )
        }) {
            return Err(());
        }
        if relative.as_os_str().is_empty() {
            return Ok(PathBuf::from("."));
        }
        Ok(relative.to_path_buf())
    }
}
