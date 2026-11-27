# stream-chunk 参考解

src/index.js 的完整 countTopLevelKeys(chunks)：跨块流式状态机（depth/inString/escaped/lastSignificant），任何切分位置（含把 `\"` 从中间切开、逐字符切块）结果一致；只数顶层键。验收器把同一载荷按 1..n 每个偏移切开跑一遍断言一致。

## 陷阱点

- 块边界可能把转义序列 `\"` 从中间切开——状态必须跨块延续（escaped 标志）。
- 字符串值里的 { } : , 不得干扰深度/键统计（inString 状态跨块）。
- 顶层键的判定 = 深度 1 且紧跟 { 或 ,（值字符串跟在 : 或 } 后不算键）。
- 块数组可含空串；逐字符切块也必须正确。
