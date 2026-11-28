// 工作区调研扫描三件套（R36 文件调研底座）：UI 文件树 / 工作区路径搜索 / grep·glob 共享
// 遍历器的 Rust 镜像。语义逐字对齐 JS 参考实现（差分验收为准，见各函数注记）：
// - `fs.scan_tree`    ⇔ app `WorkspaceTree.scan`：statSync **跟随符号链接**、隐藏项与
//                       node_modules 跳过、名字排序、深度上限；顶层子树并行下探，输出按
//                       排序槽位原位拼装（与 JS 串行实现同序）。
// - `fs.search_paths` ⇔ app `WorkspaceSearchService.searchFiles`：FIFO BFS、visited/depth/
//                       hits 三重上限、SKIP_DIRS、正斜杠相对路径小写包含匹配、基名命中
//                       优先 → 路径短优先稳定排序；层内目录 readdir+stat 并行预读，记账
//                       按序重放（上限截断点与 JS 逐目录一致）。
// - `fs.walk_files`   ⇔ kernel `WorkspaceFileWalker`：LIFO DFS、默认忽略目录、Dirent 语义
//                       （DirEntry file_type 不跟随符号链接 ⇒ symlink 整体跳过）、UTF-16
//                       字典序、maxFiles 截断显式回报。**不并行**：截断子集由遍历顺序决定，
//                       先保逐字节对等。
// 口径注记：JS `Array.sort` 与字符串比较是 UTF-16 码元字典序、`String.length` 是码元数——
// 统一经 `cmp_utf16` / `utf16_len` 镜像；`scan_tree` 相对路径保持平台分隔符（app 未归一），
// `search_paths` / `walk_files` 归一为正斜杠（app / walker 显式 split(sep).join('/')）。
use serde_json::{json, Value};
use std::{
    cmp::Ordering,
    collections::VecDeque,
    path::{Component, Path, PathBuf},
};

/// `scan_tree` 顶层并行下探的线程上限（每线程串行处理一个分片，输出与串行同序）。
const TOP_FANOUT_THREADS: usize = 32;
/// app `WorkspaceTree.scan` 的硬编码跳过目录（隐藏项之外唯一具名跳过）。
const NODE_MODULES: &str = "node_modules";
/// app `WorkspaceSearchService.SKIP_DIRS` 逐字镜像（VCS / 依赖 / 构建产物 / 运行时产物）。
const SEARCH_SKIP_DIRS: [&str; 11] = [
    ".git",
    "node_modules",
    "dist",
    "build",
    "target",
    "coverage",
    ".next",
    ".venv",
    "__pycache__",
    ".omniharness",
    ".omni-worktrees",
];
/// `search_paths` 缺省上限（app `RuntimeConfig.server.searchMaxHits` / `searchMaxDepth` 与
/// `SEARCH_MAX_VISITED` 的出厂值；调用方传值时以传值为准）。
const DEFAULT_SEARCH_LIMIT: usize = 20;
const DEFAULT_SEARCH_DEPTH: f64 = 6.0;
const DEFAULT_SEARCH_VISITED: usize = 6000;
/// `WorkspaceFileWalker.DEFAULT_IGNORED_DIRS` 逐字镜像（22 项）。
const WALKER_IGNORED_DIRS: [&str; 22] = [
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "dist",
    "build",
    "out",
    "coverage",
    "target",
    "__pycache__",
    ".venv",
    "venv",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".next",
    ".nuxt",
    ".cache",
    ".omniharness",
    ".omni-worktrees",
    "eval-data",
    "third-party",
];
/// `WorkspaceFileWalker` 缺省上限（文件数 / 最大深度）。
const DEFAULT_WALK_MAX_FILES: usize = 20000;
const DEFAULT_WALK_MAX_DEPTH: usize = 32;

pub(crate) struct FsScan;

impl FsScan {
    /// `fs.scan_tree`：app `WorkspaceTree.scan` 的镜像。
    /// 入参 `{ root, path?, depth? }`；出参 `{ ok, root, tree }`（root = resolve 后展示形态）。
    pub(crate) fn scan_tree(params: &Value) -> Result<Value, String> {
        let root = required_root(params, "fs.scan_tree")?;
        let base = Path::new(root);
        let requested = params.get("path").and_then(Value::as_str).unwrap_or(".");
        let max_depth = match params.get("depth") {
            // app：`typeof params['depth'] === 'number' ? params['depth'] : 2`——浮点原样
            // 参与 `current >= maxDepth` 比较（分数深度等效向上取整）。
            Some(value) if value.is_number() => value.as_f64().unwrap_or(2.0),
            _ => 2.0,
        };
        let resolved = lexical_join(base, requested);
        // 越界守卫：组件级 starts_with（严格于 app 的字符串前缀比较，只影响病态兄弟名，
        // 正常相对路径零差异）；错误文案与 app `AppText.t('路径越界工作区')` 同源。
        if !resolved.starts_with(base) {
            return Err("路径越界工作区".into());
        }
        // app：`existsSync(dir)` 为假时 scan 直接返回空数组（不报错）。
        let tree = if resolved.exists() {
            scan_root(&resolved, base, max_depth)
        } else {
            Vec::new()
        };
        Ok(json!({ "ok": true, "root": resolved.to_string_lossy(), "tree": tree }))
    }

    /// `fs.search_paths`：app `WorkspaceSearchService.searchFiles` 的镜像。
    /// 入参 `{ root, needle, limit?, maxDepth?, maxVisited? }`；出参 `{ ok, files }`
    /// （files = SearchHit 形状：`{ kind, id, label, hint }`，kind 恒 'file'）。
    pub(crate) fn search_paths(params: &Value) -> Result<Value, String> {
        let root = required_root(params, "fs.search_paths")?;
        let base = Path::new(root);
        let needle = params.get("needle").and_then(Value::as_str).unwrap_or("");
        if needle.is_empty() {
            return Ok(json!({ "ok": true, "files": [] }));
        }
        let limit = int_param(params, "limit").unwrap_or(DEFAULT_SEARCH_LIMIT).max(1);
        let max_depth = float_param(params, "maxDepth").unwrap_or(DEFAULT_SEARCH_DEPTH);
        let max_visited = int_param(params, "maxVisited")
            .unwrap_or(DEFAULT_SEARCH_VISITED)
            .max(1);

        // BFS（FIFO 全局序 = 层序）：整层并行预读，记账串行重放——上限截断点与 JS 逐目录一致。
        let mut queue: VecDeque<(PathBuf, f64)> = VecDeque::new();
        queue.push_back((base.to_path_buf(), 0.0));
        let mut hits: Vec<(String, String)> = Vec::new(); // (id = 相对 POSIX 路径, label = 基名)
        let mut visited: usize = 0;
        let hit_cap = limit as f64 * 4.0;
        'outer: while !queue.is_empty() && (hits.len() as f64) < hit_cap && visited < max_visited {
            let level: Vec<(PathBuf, f64)> = queue.drain(..).collect();
            let pre_read = read_level_parallel(&level);
            for (batch, entries) in level.iter().zip(&pre_read) {
                // while 条件在**目录间**复检（JS 每次出队前检查）。
                if !((hits.len() as f64) < hit_cap && visited < max_visited) {
                    break 'outer;
                }
                for (name, is_dir) in entries {
                    visited += 1;
                    if visited >= max_visited {
                        break 'outer;
                    }
                    let Some(is_dir) = *is_dir else {
                        continue; // statSync 异常：跳过该条目
                    };
                    if is_dir {
                        if batch.1 + 1.0 <= max_depth && !SEARCH_SKIP_DIRS.contains(&name.as_str())
                        {
                            queue.push_back((batch.0.join(name), batch.1 + 1.0));
                        }
                        continue;
                    }
                    let relative_path = relative_posix(base, &batch.0.join(name));
                    if relative_path.to_lowercase().contains(needle) {
                        hits.push((relative_path, name.clone()));
                    }
                }
            }
        }
        // 命中排序：基名命中优先，其次路径短优先（UTF-16 长度口径）；V8 sort 稳定 ⇒ Rust
        // `sort_by`（同为稳定排序）平局次序一致。
        hits.sort_by(|a, b| {
            let a_name = i32::from(!a.1.to_lowercase().contains(needle));
            let b_name = i32::from(!b.1.to_lowercase().contains(needle));
            a_name.cmp(&b_name).then_with(|| utf16_len(&a.0).cmp(&utf16_len(&b.0)))
        });
        hits.truncate(limit);
        let files: Vec<Value> = hits
            .into_iter()
            .map(|(id, label)| {
                // hint = 去掉「/基名」后的目录前缀（UTF-16 slice 口径），空则 '.'。
                let keep = utf16_len(&id).saturating_sub(utf16_len(&label) + 1);
                let hint = utf16_prefix(&id, keep);
                let hint = if hint.is_empty() { ".".to_string() } else { hint };
                json!({ "kind": "file", "id": id, "label": label, "hint": hint })
            })
            .collect();
        Ok(json!({ "ok": true, "files": files }))
    }

    /// `fs.walk_files`：kernel `WorkspaceFileWalker.list` 的镜像（grep / glob 共享底座）。
    /// 入参 `{ root, maxFiles?, maxDepth?, includeHidden?, ignoredDirs? }`；
    /// 出参 `{ ok, files, truncated }`（files = 正斜杠相对路径，UTF-16 字典序）。
    pub(crate) fn walk_files(params: &Value) -> Result<Value, String> {
        let root = required_root(params, "fs.walk_files")?;
        let base = Path::new(root);
        let max_files = int_param(params, "maxFiles").unwrap_or(DEFAULT_WALK_MAX_FILES);
        let max_depth = int_param(params, "maxDepth").unwrap_or(DEFAULT_WALK_MAX_DEPTH);
        let include_hidden = params.get("includeHidden") == Some(&Value::Bool(true));
        let mut ignored: Vec<&str> = WALKER_IGNORED_DIRS.to_vec();
        if let Some(extra) = params.get("ignoredDirs").and_then(Value::as_array) {
            ignored.extend(extra.iter().filter_map(Value::as_str));
        }

        // LIFO DFS 逐字镜像（不并行：截断子集由遍历顺序决定，先保字节对等）。
        let mut files: Vec<String> = Vec::new();
        let mut truncated = false;
        let mut stack: Vec<(PathBuf, usize)> = vec![(base.to_path_buf(), 0)];
        while let Some((dir, depth)) = stack.pop() {
            for (name, file_type) in read_dir_typed(&dir) {
                // 上限检查在每个条目处理前（JS 循环体首行），触顶立即带截断标记返回。
                if files.len() >= max_files {
                    truncated = true;
                    break;
                }
                // Dirent 语义：symlink 的 file_type 既非 dir 也非 file ⇒ 整体跳过。
                if file_type.is_dir() {
                    if depth + 1 <= max_depth
                        && !ignored.contains(&name.as_str())
                        && (include_hidden || !name.starts_with('.'))
                    {
                        stack.push((dir.join(&name), depth + 1));
                    }
                    continue;
                }
                if file_type.is_file() && (include_hidden || !name.starts_with('.')) {
                    files.push(relative_posix(base, &dir.join(&name)));
                }
            }
            if truncated {
                break;
            }
        }
        files.sort_by(|a, b| cmp_utf16(a, b));
        Ok(json!({ "ok": true, "files": files, "truncated": truncated }))
    }
}

/// 目录树扫描槽位：文件项即刻成形，目录项占位待并行子树回收后原位拼装。
enum ScanSlot {
    Dir { name: String, rel: String, full: PathBuf },
    File(Value),
}

/// 顶层扫描：排序后按槽位收集，目录子树并行下探（≤32 线程分片，各分片内串行）。
fn scan_root(dir: &Path, base: &Path, max_depth: f64) -> Vec<Value> {
    let mut slots: Vec<ScanSlot> = Vec::new();
    let mut entries = read_dir_scanned(dir);
    // JS：`for (const name of names.sort())`——名字 UTF-16 字典序后遍历。
    entries.sort_by(|a, b| cmp_utf16(&a.0, &b.0));
    for (name, full, is_dir) in entries {
        if name.starts_with('.') || name == NODE_MODULES {
            continue;
        }
        // statSync 跟随符号链接；失败条目跳过（JS catch continue）。
        let Some(is_dir) = is_dir else {
            continue;
        };
        let rel = relative_native(base, &full);
        if is_dir {
            slots.push(ScanSlot::Dir { name, rel, full });
        } else {
            slots.push(ScanSlot::File(json!({ "name": name, "path": rel, "type": "file" })));
        }
    }
    let dir_indices: Vec<usize> = slots
        .iter()
        .enumerate()
        .filter_map(|(index, slot)| matches!(slot, ScanSlot::Dir { .. }).then_some(index))
        .collect();
    let children: Vec<Vec<Value>> = if max_depth <= 1.0 {
        vec![Vec::new(); dir_indices.len()]
    } else {
        let fulls: Vec<&PathBuf> = dir_indices
            .iter()
            .map(|&index| match &slots[index] {
                ScanSlot::Dir { full, .. } => full,
                ScanSlot::File(_) => unreachable!("dir_indices 只收集目录槽位"),
            })
            .collect();
        std::thread::scope(|scope| {
            let chunk_size = fulls.len().div_ceil(TOP_FANOUT_THREADS).max(1);
            let handles: Vec<_> = fulls
                .chunks(chunk_size)
                .map(|slice| {
                    scope.spawn(move || {
                        slice
                            .iter()
                            .map(|full| scan_dir(full, base, max_depth, 1.0))
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            handles
                .into_iter()
                .flat_map(|handle| handle.join().unwrap_or_default())
                .collect()
        })
    };
    let mut out: Vec<Value> = Vec::with_capacity(slots.len());
    let mut kids = children.into_iter();
    for slot in slots {
        match slot {
            ScanSlot::File(value) => out.push(value),
            ScanSlot::Dir { name, rel, .. } => {
                let subtree = kids.next().unwrap_or_default();
                out.push(json!({ "name": name, "path": rel, "type": "dir", "children": subtree }));
            }
        }
    }
    out
}

/// 深层串行扫描（current ≥ 1；语义与 JS `WorkspaceTree.scan` 逐行对齐）。
fn scan_dir(dir: &Path, base: &Path, max_depth: f64, current: f64) -> Vec<Value> {
    if current >= max_depth {
        return Vec::new();
    }
    let mut out: Vec<Value> = Vec::new();
    let mut entries = read_dir_scanned(dir);
    // JS：`for (const name of names.sort())`——名字 UTF-16 字典序后遍历。
    entries.sort_by(|a, b| cmp_utf16(&a.0, &b.0));
    for (name, full, is_dir) in entries {
        if name.starts_with('.') || name == NODE_MODULES {
            continue;
        }
        let Some(is_dir) = is_dir else {
            continue;
        };
        let rel = relative_native(base, &full);
        if is_dir {
            let subtree = scan_dir(&full, base, max_depth, current + 1.0);
            out.push(json!({ "name": name, "path": rel, "type": "dir", "children": subtree }));
        } else {
            out.push(json!({ "name": name, "path": rel, "type": "file" }));
        }
    }
    out
}

/// UTF-16 码元字典序比较（JS `Array.sort` / 字符串比较口径）。
fn cmp_utf16(a: &str, b: &str) -> Ordering {
    let mut left = a.encode_utf16();
    let mut right = b.encode_utf16();
    loop {
        match (left.next(), right.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
            }
        }
    }
}

/// JS `String.length` 口径：UTF-16 码元数。
fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// UTF-16 码元前缀截取（JS `String.prototype.slice` 口径）。
fn utf16_prefix(text: &str, units: usize) -> String {
    let encoded: Vec<u16> = text.encode_utf16().take(units).collect();
    String::from_utf16_lossy(&encoded)
}

/// 词法路径拼接（JS `path.resolve` 的窄口径：绝对入参直接采用，`.` 折叠、`..` 上弹）。
fn lexical_join(base: &Path, requested: &str) -> PathBuf {
    let raw = Path::new(requested);
    let combined = if raw.is_absolute() { raw.to_path_buf() } else { base.join(raw) };
    let mut out = PathBuf::new();
    for component in combined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// 平台分隔符相对路径（app `WorkspaceTree.scan` 的 `relative(base, full)` 口径，Windows 反斜杠）。
fn relative_native(base: &Path, full: &Path) -> String {
    match full.strip_prefix(base) {
        Ok(rest) => rest.to_string_lossy().into_owned(),
        Err(_) => full.to_string_lossy().into_owned(),
    }
}

/// 正斜杠相对路径（app 搜索与 walker 的 `split(sep).join('/')` 口径）。
fn relative_posix(base: &Path, full: &Path) -> String {
    relative_native(base, full).replace('\\', "/")
}

/// readdir 条目（名字 + 路径 + statSync 口径的目录判定，OS 原序）；目录不可读返回空
/// （JS catch → continue 同语义）。判定走**流内属性快路径**（Windows FindFirstFile 自带
/// 属性，非符号链接条目零额外系统调用——std::fs::metadata 在 Windows 是「开句柄再查询」，
/// 每条目 ~160µs，是 readdir 流属性的 30 倍）；符号链接条目回退跟随查询（statSync 跟随语义）。
fn read_dir_scanned(dir: &Path) -> Vec<(String, PathBuf, Option<bool>)> {
    match std::fs::read_dir(dir) {
        Ok(read) => read
            .flatten()
            .map(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                let path = entry.path();
                let is_dir = scanned_is_dir(&entry);
                (name, path, is_dir)
            })
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// statSync 跟随语义的目录判定（None = stat 异常，调用方按 JS `catch { continue }` 跳过）。
fn scanned_is_dir(entry: &std::fs::DirEntry) -> Option<bool> {
    match entry.file_type() {
        // 非符号链接：FindFirstFile 流内属性即最终判定（与跟随语义一致）。
        Ok(file_type) if !file_type.is_symlink() => Some(file_type.is_dir()),
        // 符号链接 / junction（或 file_type 异常）：跟随目标判定。
        _ => stat_is_dir(&entry.path()),
    }
}

/// 跟随符号链接的目录判定（Windows GetFileAttributesExW = libuv statSync 同款属性查询，
/// 不开文件句柄；失败（缺失/竞态删除）返回 None）。
#[cfg(windows)]
fn stat_is_dir(path: &Path) -> Option<bool> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileAttributesExW, FILE_ATTRIBUTE_DIRECTORY, GET_FILEEX_INFO_LEVELS,
        GetFileExInfoStandard, WIN32_FILE_ATTRIBUTE_DATA,
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut data: WIN32_FILE_ATTRIBUTE_DATA = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        GetFileAttributesExW(wide.as_ptr(), GetFileExInfoStandard as GET_FILEEX_INFO_LEVELS, &mut data as *mut WIN32_FILE_ATTRIBUTE_DATA as *mut core::ffi::c_void)
    };
    if ok != 0 {
        Some(data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0)
    } else {
        None
    }
}

/// 非 Windows：std::fs::metadata 即属性查询语义（statx，无句柄开销问题）。
#[cfg(not(windows))]
fn stat_is_dir(path: &Path) -> Option<bool> {
    std::fs::metadata(path).ok().map(|meta| meta.is_dir())
}

/// readdir 条目带 Dirent 语义类型（file_type 不跟随符号链接）；目录不可读返回空。
fn read_dir_typed(dir: &Path) -> Vec<(String, std::fs::FileType)> {
    match std::fs::read_dir(dir) {
        Ok(read) => read
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                let file_type = entry.file_type().ok()?;
                Some((name, file_type))
            })
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// BFS 层内目录并行预读（readdir 流内属性快路径 + 符号链接回退跟随；None = 跳过）。
fn read_level_parallel(level: &[(PathBuf, f64)]) -> Vec<Vec<(String, Option<bool>)>> {
    std::thread::scope(|scope| {
        let chunk_size = level.len().div_ceil(TOP_FANOUT_THREADS).max(1);
        let handles: Vec<_> = level
            .chunks(chunk_size)
            .map(|slice| {
                scope.spawn(move || {
                    slice
                        .iter()
                        .map(|(dir, _)| {
                            match std::fs::read_dir(dir) {
                                Ok(read) => read
                                    .flatten()
                                    .map(|entry| {
                                        let name =
                                            entry.file_name().to_string_lossy().into_owned();
                                        let is_dir = scanned_is_dir(&entry);
                                        (name, is_dir)
                                    })
                                    .collect(),
                                Err(_) => Vec::new(),
                            }
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|handle| handle.join().unwrap_or_default())
            .collect()
    })
}

/// root 参数校验：必需 + 绝对路径（镜像 `WorkspaceRoot::open` 的绝对性检查文案）。
fn required_root<'a>(params: &'a Value, method: &str) -> Result<&'a str, String> {
    let root = params
        .get("root")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{method} requires root"))?;
    if !Path::new(root).is_absolute() {
        return Err("workspace root must be absolute".into());
    }
    Ok(root)
}

/// 非负整数参数（usize 口径）。
fn int_param(params: &Value, key: &str) -> Option<usize> {
    params
        .get(key)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value >= 0.0)
        .map(|value| value.floor() as usize)
}

/// 浮点参数（f64 口径，深度比较原样参与）。
fn float_param(params: &Value, key: &str) -> Option<f64> {
    params.get(key).and_then(Value::as_f64).filter(|value| value.is_finite())
}
