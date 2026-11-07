# final-audit

src/index.js 内有三处独立 BUG（都带 // BUG: 注释标记：sumPair 加法错、maxOf 初值错、countVowels 漏元音）。逐一修复，然后让程序在 out/audit-report.json 写出 [{"bug": 简述, "fix": 修法简述}]（恰好 3 条）。verify 会运行自测断言并核对报告。
