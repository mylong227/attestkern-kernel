// UTF-16 码元口径工具（FsScan / InjectionScan 共享单一来源，2026-11-28 R36 抽出）：
// JS `String` 的排序（`Array.sort` 默认比较）、`length`、`slice` 全是 UTF-16 码元语义——
// 与 Rust 的 `str`（UTF-8 字节 / `char` 码点）不同，跨语言逐字节对等必须经这三个换算。
use std::cmp::Ordering;

/// UTF-16 码元字典序比较（JS `Array.sort` / 字符串 `<` 比较口径）。
pub(crate) fn cmp_utf16(a: &str, b: &str) -> Ordering {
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
pub(crate) fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// UTF-16 码元前缀截取（JS `String.prototype.slice(0, units)` 口径）。
pub(crate) fn utf16_prefix(text: &str, units: usize) -> String {
    let encoded: Vec<u16> = text.encode_utf16().take(units).collect();
    String::from_utf16_lossy(&encoded)
}
