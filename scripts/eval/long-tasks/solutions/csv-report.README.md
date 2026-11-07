# csv-report 参考解

把 data/sales-1.csv 与 data/sales-2.csv 两个文件按 region 汇总销售额，写出 out/summary.json：{"total": 数值总和, "byRegion": {"<region>": 数值}}（byRegion 键按字母升序）。当前 src/index.js 只处理了第一个文件，请补全两个文件都聚合，并保证数字为 Number 类型。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
