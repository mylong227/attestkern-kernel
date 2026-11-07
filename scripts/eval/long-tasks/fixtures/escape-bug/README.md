# escape-bug

src/index.js 的 htmlEscape 应转义五个字符 & < > " '，当前漏了引号（会被属性注入）。修复它（& 必须最先转义避免双重转义）。
