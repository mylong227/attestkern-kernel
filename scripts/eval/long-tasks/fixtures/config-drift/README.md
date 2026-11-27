# config-drift

实现 `deepMerge(base, override)`（src/index.js 导出），用于把 `config/override.json` 的漂移合并到 `config/base.json` 上：

1. 两边都是普通对象（非 null、非数组）时**递归合并**，override 优先。
2. 数组与标量（含 null、false、0、""）**整体替换**，不递归。
3. override 中的 `undefined` 跳过（保留 base 值）。
4. override 新增的键照常写入。
5. 返回新对象，**不修改入参**（base 子树也不得被共享引用污染）。

陷阱：显式 `null` / `0` / `false` / 空串必须覆盖 base——用 `if (value)` 之类真值判断会把它们当「没有」丢掉。
