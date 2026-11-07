# sort-stability 参考解

src/index.js 的 sortRecords(records) 应按 age **降序**、age 相同时按 name 升序（稳定）返回新数组（不改入参）。当前比较器两个维度都写反了。修复它。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
