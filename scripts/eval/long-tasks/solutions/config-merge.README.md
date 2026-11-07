# config-merge 参考解

实现 deepMerge(base, override)：普通对象递归合并（override 优先），数组与标量**整体替换**，undefined 跳过（保留 base 值）。返回新对象不改入参。当前未实现。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
