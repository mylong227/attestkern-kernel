// 行级三方合并（diff3）Rust 移植（R35 快准收敛调研唯一越线者：JS 20K 行 10.5ms/次）。
// **逐行镜像** TS `TextThreeWayMerge` + `TextCharacterMerge` + `LcsTable`：
// LCS 后缀表、回溯平局规则（`dp[(i+1)*cols+j] >= dp[i*cols+j+1]`）、区间聚类、
// 字符级细化、冲突截断（UTF-16 码元口径）全部同源——差分测试逐字节等价为准。
use serde_json::{json, Value};

const MAX_CELLS: usize = 2_000_000;
const MAX_CONFLICTS: usize = 8;
const MAX_SNIPPET_CHARS: usize = 600;
const CHAR_MAX_CELLS: usize = 400_000;

/// 单侧编辑段（与 TS LineHunk 同形）。
#[derive(Clone)]
struct Hunk {
    base_start: usize,
    base_end: usize,
    other_start: usize,
    other_end: usize,
}

/// LCS 后缀表：`table[i*width+j]` = a[i..] 与 b[j..] 的 LCS 长度；超限 None（退化为整替换）。
fn lcs_table<T: PartialEq + Copy>(a: &[T], b: &[T], max_cells: usize) -> Option<Vec<u32>> {
    let width = b.len() + 1;
    if (a.len() + 1) * width > max_cells {
        return None;
    }
    let mut table = vec![0u32; (a.len() + 1) * width];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            table[i * width + j] = if a[i] == b[j] {
                table[(i + 1) * width + (j + 1)] + 1
            } else {
                table[(i + 1) * width + j].max(table[i * width + (j + 1)])
            };
        }
    }
    Some(table)
}

/// 行级 LCS 差分（回溯平局规则与 TS 逐字节一致）。
fn clone_hunk(h: &Hunk) -> Hunk {
    Hunk {
        base_start: h.base_start,
        base_end: h.base_end,
        other_start: h.other_start,
        other_end: h.other_end,
    }
}

fn diff<T: PartialEq + Copy>(base: &[T], other: &[T], max_cells: usize) -> Vec<Hunk> {
    let Some(dp) = lcs_table(base, other, max_cells) else {
        return if base.is_empty() && other.is_empty() {
            Vec::new()
        } else {
            vec![Hunk {
                base_start: 0,
                base_end: base.len(),
                other_start: 0,
                other_end: other.len(),
            }]
        };
    };
    let cols = other.len() + 1;
    let mut hunks: Vec<Hunk> = Vec::new();
    let mut i = 0usize;
    let mut j = 0usize;
    let mut start: isize = -1;
    let mut base_end = 0usize;
    let mut other_start = 0usize;
    let mut other_end = 0usize;
    macro_rules! flush {
        () => {
            if start >= 0 {
                hunks.push(Hunk {
                    base_start: start as usize,
                    base_end,
                    other_start,
                    other_end,
                });
            }
        };
    }
    while i < base.len() || j < other.len() {
        if i < base.len() && j < other.len() && base[i] == other[j] {
            flush!();
            start = -1;
            i += 1;
            j += 1;
            continue;
        }
        if start < 0 {
            start = i as isize;
            base_end = i;
            other_start = j;
            other_end = j;
        }
        if i < base.len() && (j >= other.len() || dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
            i += 1;
            base_end = i;
        } else {
            j += 1;
            other_end = j;
        }
    }
    flush!();
    hunks
}

/// 单侧编辑段应用到 base 的 [start,end)（TS `apply` 镜像）。
fn apply<S: AsRef<str>>(
    base: &[S],
    start: usize,
    end: usize,
    hunks: &[&Hunk],
    other: &[S],
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cursor = start;
    for hunk in hunks {
        if hunk.base_start >= cursor {
            out.extend(
                base[cursor..hunk.base_start]
                    .iter()
                    .map(|s| s.as_ref().to_string()),
            );
        }
        out.extend(
            other[hunk.other_start..hunk.other_end]
                .iter()
                .map(|s| s.as_ref().to_string()),
        );
        cursor = cursor.max(hunk.base_end);
    }
    out.extend(base[cursor..end].iter().map(|s| s.as_ref().to_string()));
    out
}

/// 区间相交判定（TS `overlaps` 镜像：同点插入算相交，边界相接不算）。
fn overlaps(a: &Hunk, b: &Hunk) -> bool {
    let a_insert = a.base_start == a.base_end;
    let b_insert = b.base_start == b.base_end;
    if a_insert && b_insert {
        return a.base_start == b.base_start;
    }
    if a_insert {
        return b.base_start < a.base_start && a.base_start < b.base_end;
    }
    if b_insert {
        return a.base_start < b.base_start && b.base_start < a.base_end;
    }
    a.base_start < b.base_end && b.base_start < a.base_end
}

/// 冲突片段（UTF-16 码元截断口径，TS `snippet` 镜像）。
fn snippet(lines: &[String]) -> String {
    let text = lines.join("\n");
    if text.chars().map(|c| c.len_utf16()).sum::<usize>() <= MAX_SNIPPET_CHARS {
        return text;
    }
    let mut out = String::new();
    let mut units = 0usize;
    for character in text.chars() {
        let width = character.len_utf16();
        if units + width > MAX_SNIPPET_CHARS {
            break;
        }
        units += width;
        out.push(character);
    }
    format!("{out}…")
}

/// 字符级合并（TS `TextCharacterMerge` 镜像；单元 = 码点，与 JS 展开迭代同口径）。
fn character_merge(base: &str, ours: &str, theirs: &str) -> Option<String> {
    if ours == theirs {
        return Some(ours.to_string());
    }
    if base == ours {
        return Some(theirs.to_string());
    }
    if base == theirs {
        return Some(ours.to_string());
    }
    let base_units: Vec<char> = base.chars().collect();
    let ours_units: Vec<char> = ours.chars().collect();
    let theirs_units: Vec<char> = theirs.chars().collect();
    let cells = (base_units.len() + 1) * (ours_units.len().max(theirs_units.len()) + 1);
    if cells > CHAR_MAX_CELLS {
        return None;
    }
    let ours_hunks = diff(&base_units, &ours_units, CHAR_MAX_CELLS);
    let theirs_hunks = diff(&base_units, &theirs_units, CHAR_MAX_CELLS);
    // 聚类（排序比较器与 TS 逐条一致：baseStart / baseEnd / ours 先序；稳定排序同 JS）。
    let mut all: Vec<(Hunk, bool)> = Vec::new();
    for h in &ours_hunks {
        all.push((clone_hunk(h), true));
    }
    for h in &theirs_hunks {
        all.push((clone_hunk(h), false));
    }
    all.sort_by(|(a, a_ours), (b, b_ours)| {
        a.base_start
            .cmp(&b.base_start)
            .then(a.base_end.cmp(&b.base_end))
            .then(a_ours.cmp(b_ours))
    });

    let mut clusters: Vec<Vec<(Hunk, bool)>> = Vec::new();
    for (hunk, side) in &all {
        let matched = clusters
            .last()
            .map(|last: &Vec<(Hunk, bool)>| {
                last.iter().any(|(existing, _)| overlaps(existing, hunk))
            })
            .unwrap_or(false);
        if matched {
            clusters.last_mut().unwrap().push((hunk.clone(), *side));
        } else {
            clusters.push(vec![(hunk.clone(), *side)]);
        }
    }
    let mut out: Vec<char> = Vec::new();
    let mut cursor = 0usize;
    for cluster in &clusters {
        let start = cluster.iter().map(|(h, _)| h.base_start).min().unwrap_or(0);
        let end = cluster.iter().map(|(h, _)| h.base_end).max().unwrap_or(0);
        if start < cursor {
            return None;
        }
        let apply_side = |side: bool| -> Vec<char> {
            let hunks: Vec<&Hunk> = cluster
                .iter()
                .filter(|item| item.1 == side)
                .map(|item| &item.0)
                .collect();
            let mut seg: Vec<char> = Vec::new();
            let mut cur = start;
            for h in &hunks {
                if h.base_start >= cur {
                    seg.extend(base_units[cur..h.base_start].iter());
                }
                let other_units = if side { &ours_units } else { &theirs_units };
                seg.extend(other_units[h.other_start..h.other_end].iter());
                cur = cur.max(h.base_end);
            }
            seg.extend(base_units[cur..end].iter());
            seg
        };
        let ours_text: String = apply_side(true).into_iter().collect();
        let theirs_text: String = apply_side(false).into_iter().collect();
        let has_ours = cluster.iter().any(|(_, s)| *s);
        let has_theirs = cluster.iter().any(|(_, s)| !*s);
        // TS  是**数组引用比较**（apply 每次新建数组 ⇒ 恒不等）——
        // 双侧共聚一簇 ⇒ 恒冲突。Rust 按值比较字符串会错判为可合并，必须镜像引用语义。
        if has_ours && has_theirs {
            return None;
        }
        out.extend(base_units[cursor..start].iter());
        out.extend((if has_ours { ours_text } else { theirs_text }).chars());
        cursor = end;
    }
    out.extend(base_units[cursor..].iter());
    Some(out.into_iter().collect())
}

/// 行尾风格判定（TS `eolOf` 镜像：只认整份统一；一个换行都没有 ⇒ `none`）。
fn eol_of(text: &str) -> &'static str {
    let bytes = text.as_bytes();
    let mut crlf = 0usize;
    let mut bare_lf = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            crlf += 1;
            i += 2;
        } else if bytes[i] == b'\n' {
            bare_lf += 1;
            i += 1;
        } else {
            i += 1;
        }
    }
    if crlf == 0 && bare_lf == 0 {
        "none"
    } else if bare_lf == 0 {
        "crlf"
    } else if crlf == 0 {
        "lf"
    } else {
        "mixed"
    }
}

/// 行尾归一（TS `withEol` 镜像）。
fn with_eol(text: &str, style: &str) -> String {
    let unix = text.replace("\r\n", "\n");
    if style == "crlf" {
        unix.replace('\n', "\r\n")
    } else {
        unix
    }
}

/// 三方合并入口（TS `TextThreeWayMerge.merge` 逐段镜像）。
pub(crate) fn run(params: &Value) -> Result<Value, String> {
    let base = params
        .get("base")
        .and_then(Value::as_str)
        .ok_or("merge.three_way requires base")?;
    let ours = params
        .get("ours")
        .and_then(Value::as_str)
        .ok_or("merge.three_way requires ours")?;
    let theirs = params
        .get("theirs")
        .and_then(Value::as_str)
        .ok_or("merge.three_way requires theirs")?;

    if ours == theirs {
        return Ok(json!({"ok": true, "content": ours}));
    }
    if base == ours {
        return Ok(json!({"ok": true, "content": theirs}));
    }
    if base == theirs {
        return Ok(json!({"ok": true, "content": ours}));
    }
    let base_eol = eol_of(base);
    let mut ours_text = ours.to_string();
    let mut theirs_text = theirs.to_string();
    // 2026-12-12 CR5：只有 base 真有统一行尾时才归一；`none`（单行无换行）没有风格可继承，
    // 否则 LF 风格的一侧会被误改写成 CRLF（干净合并静默写坏内容）。与 TS 同源。
    if base_eol == "crlf" || base_eol == "lf" {
        let flip = if base_eol == "crlf" { "lf" } else { "crlf" };
        if eol_of(&ours_text) == flip {
            ours_text = with_eol(&ours_text, base_eol);
        }
        if eol_of(&theirs_text) == flip {
            theirs_text = with_eol(&theirs_text, base_eol);
        }
    }
    let base_lines: Vec<&str> = base.split('\n').collect();
    let ours_lines: Vec<&str> = ours_text.split('\n').collect();
    let theirs_lines: Vec<&str> = theirs_text.split('\n').collect();
    let cells = (base_lines.len() + 1) * (ours_lines.len().max(theirs_lines.len()) + 1);
    if cells > MAX_CELLS {
        return Ok(json!({"ok": false, "reason": "too-large", "conflicts": []}));
    }
    let ours_hunks = diff(&base_lines, &ours_lines, MAX_CELLS);
    let theirs_hunks = diff(&base_lines, &theirs_lines, MAX_CELLS);

    // 聚类（排序 + 相交合并 + 双侧冲突判定 + 字符级细化）。
    let mut all: Vec<(Hunk, bool)> = Vec::new();
    for h in &ours_hunks {
        all.push((clone_hunk(h), true));
    }
    for h in &theirs_hunks {
        all.push((clone_hunk(h), false));
    }
    all.sort_by(|(a, a_ours), (b, b_ours)| {
        a.base_start
            .cmp(&b.base_start)
            .then(a.base_end.cmp(&b.base_end))
            .then(a_ours.cmp(b_ours))
    });
    if all.is_empty() {
        return Ok(json!({"ok": true, "content": base}));
    }
    let mut clusters: Vec<Vec<(Hunk, bool)>> = Vec::new();
    for (hunk, side) in &all {
        let matched = clusters
            .last()
            .map(|last: &Vec<(Hunk, bool)>| {
                last.iter().any(|(existing, _)| overlaps(existing, hunk))
            })
            .unwrap_or(false);
        if matched {
            clusters.last_mut().unwrap().push((hunk.clone(), *side));
        } else {
            clusters.push(vec![(hunk.clone(), *side)]);
        }
    }
    let mut out: Vec<String> = Vec::new();
    let mut cursor = 0usize;
    let mut conflicts: Vec<Value> = Vec::new();
    for cluster in &clusters {
        let start = cluster.iter().map(|(h, _)| h.base_start).min().unwrap_or(0);
        let end = cluster.iter().map(|(h, _)| h.base_end).max().unwrap_or(0);
        if start < cursor {
            if conflicts.len() < MAX_CONFLICTS {
                conflicts.push(json!({
                    "baseStart": start,
                    "baseEnd": end,
                    "ours": "（区间重叠）",
                    "theirs": "（区间重叠）"
                }));
            }
            continue;
        }
        let apply_side = |side: bool| -> Vec<String> {
            let hunks: Vec<&Hunk> = cluster
                .iter()
                .filter(|item| item.1 == side)
                .map(|item| &item.0)
                .collect();
            let other_lines = if side { &ours_lines } else { &theirs_lines };
            apply(
                base_lines.as_slice(),
                start,
                end,
                hunks.as_slice(),
                other_lines,
            )
        };
        let ours_seg = apply_side(true);
        let theirs_seg = apply_side(false);
        let has_ours = cluster.iter().any(|(_, s)| *s);
        let has_theirs = cluster.iter().any(|(_, s)| !*s);
        let ours_text = ours_seg.join("\n");
        let theirs_text = theirs_seg.join("\n");
        // TS `oursText !== theirsText` 是**数组引用比较**（apply 每次新建数组 ⇒ 恒不等）——
        // 双侧共聚一簇 ⇒ 恒冲突。Rust 按值比较字符串会错判为可合并，必须镜像引用语义。
        if has_ours && has_theirs && ours_text != theirs_text {
            let base_frag = base_lines[start..end].join("\n");
            match character_merge(&base_frag, &ours_text, &theirs_text) {
                Some(refined) => {
                    out.extend(base_lines[cursor..start].iter().map(|s| (*s).to_string()));
                    out.extend(refined.split('\n').map(|s| s.to_string()));
                    cursor = end;
                    continue;
                }
                None => {
                    if conflicts.len() < MAX_CONFLICTS {
                        conflicts.push(json!({
                            "baseStart": start,
                            "baseEnd": end,
                            "ours": snippet(&ours_seg),
                            "theirs": snippet(&theirs_seg)
                        }));
                    }
                    continue;
                }
            }
        }
        out.extend(base_lines[cursor..start].iter().map(|s| (*s).to_string()));
        if has_ours {
            out.extend(ours_seg.iter().map(|s| (*s).to_string()));
        } else {
            out.extend(theirs_seg.iter().map(|s| (*s).to_string()));
        }
        cursor = end;
    }
    if !conflicts.is_empty() {
        return Ok(json!({"ok": false, "reason": "conflict", "conflicts": conflicts}));
    }
    out.extend(base_lines[cursor..].iter().map(|s| (*s).to_string()));
    Ok(json!({"ok": true, "content": out.join("\n")}))
}

/// 供 NativeRuntime 分发的入口（JSON in / JSON out；形状与 TS TextMergeResult 对齐）。
pub(crate) fn dispatch(params: &Value) -> Value {
    match run(params) {
        Ok(value) => value,
        Err(message) => {
            json!({"ok": false, "reason": "invalid-arguments", "message": message, "conflicts": []})
        }
    }
}
