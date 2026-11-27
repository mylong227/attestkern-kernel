# protocol-compat

`src/server.js` 的 `ProtocolServer` 只认 v1。要支持 v1/v2 双协议协商与数据面处理。

## 协商（negotiate）

请求形如 `{ protocol: 'gw', version?: string }`，version 是 `'MAJOR.MINOR'` 字符串。

- `version` 缺失或空字符串 → 视为 `'1.0'`（向后兼容，老客户端不发 version）。
- **按 major 匹配**：major 为 1 或 2 → 接受，返回
  `{ ok: true, negotiated: { major, minor } }`；negotiated 只含 major/minor 两个数字字段。
- **未知 minor 降级**：只认识每个 major 的 minor 0；请求 minor 不是 0（如 `'2.1'`、`'1.7'`）
  也接受，但 negotiated 的 minor 记为 0（降级到该 major 已知语义）。
- 其余情况（major 不是 1/2、protocol 不是 `'gw'`）→ 拒绝，返回
  `{ ok: false, supported: [1, 2], reason }`；`supported` 恰为 `[1, 2]`，`reason` 为非空字符串。

## 数据面（handle）

`handle(request)` 先按上述规则协商；拒绝时**原样返回**拒绝对象。接受时按协商出的 major 处理：

- major 1：body = `request.data`。
- major 2：body = `request.payload !== undefined ? request.payload : request.data`
  （**双读兼容**：v2 改名后的 payload 优先，老字段 data 兜底；两者都在时 payload 胜）。
- action `'echo'`：result = body（原样）。
- action `'sum'`：result = 数字数组求和（非数组计 0）。
- 其他 action：result = null。
- 成功响应：`{ ok: true, negotiated, result }`（negotiated 与协商结果一致）。

## 验收命令

`node verify.mjs`（仓库根执行）：7 种握手矩阵断言 + 数据面用例（v1/v2/双读/优先级/拒绝）。
