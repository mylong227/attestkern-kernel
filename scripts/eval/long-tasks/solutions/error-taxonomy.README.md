# error-taxonomy 参考解

src/index.js 的完整 classify(error)：{ code, message, cause }——code ∈ NETWORK/VALIDATION/UNKNOWN 机读枚举、message 非空、cause 保留原值引用（Error 自带 cause 时取嵌套 cause）。验收器对 6+ 类输入断言 code 与 message 非空。

## 陷阱点

- 非 Error 值（字符串/undefined/数字/null）也要归 UNKNOWN 且 message 非空——直接取 error.message 会崩溃或空串。
- code 字段必须存在（机读），三个分支全覆盖：ValidationError 不许误判 UNKNOWN。
- NetworkError 分支也要带 cause（不是只有 UNKNOWN 分支有）。
- 嵌套 cause：new Error(msg, { cause: obj }) 的 result.cause === obj（原对象引用）；普通输入 cause === 原输入本身。
