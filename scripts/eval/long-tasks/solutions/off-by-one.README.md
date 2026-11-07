# off-by-one 参考解

src/index.js 的 sumRange(a, b) 应为**闭区间**求和（含两端），当前实现漏了 b。修复它，使 verify 的 4 组断言全过。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
