# protocol-compat 参考解

关键决策：

1. **协商按 major 匹配**：`parseVersion` 把 version 缺失/空统一为 `'1.0'`（向后兼容）；
   major ∈ [1,2] 一律接受，未知 minor（2.1、1.7）降级记为该 major 已知语义 minor 0；
   其余 major 与非 `gw` protocol 统一走 `reject()`——`supported` 恒为 `[1,2]`、reason 非空。
2. **数据面双读**：major 2 时 `payload !== undefined ? payload : data`——改名后的新字段优先、
   老字段兜底，同时兼容只带其一的客户端；major 1 只读 `data`。
3. **拒绝透传**：handle 内部先协商，拒绝对象原样返回（不包一层 result）。
4. negotiated 只含 `{major, minor}` 两个数字字段，响应结构与 README 契约逐字一致。
