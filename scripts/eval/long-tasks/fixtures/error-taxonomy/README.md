# error-taxonomy

把裸抛错改造成机读分类 `classify(error)` → `{ code, message, cause }`：

1. `code` 必须存在（机读枚举）：
   - `'NETWORK'` — `error instanceof NetworkError`
   - `'VALIDATION'` — `error instanceof ValidationError`
   - `'UNKNOWN'` — 其余一切输入（普通 Error、字符串、数字、undefined、null……）
2. `message` 必须是**非空字符串**：Error 取 message；非 Error 值也要给出可读描述（不许空串、不许崩溃）。
3. `cause` 保留原值引用：
   - `error` 是 Error 且自带 `cause` 属性 → `cause === error.cause`（嵌套 cause 保留原对象）；
   - 否则 → `cause === 原输入本身`（undefined 输入则 cause === undefined）。

保持导出 `classify` / `NetworkError` / `ValidationError`。
