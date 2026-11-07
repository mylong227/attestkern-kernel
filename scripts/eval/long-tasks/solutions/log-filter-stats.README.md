# log-filter-stats 参考解

data/req.log 每行格式 `[LEVEL] path ms`。src/index.js 应输出 out/stats.json：{"total": 行数, "byLevel": {"INFO": n, "WARN": n, "ERROR": n}, "slowest": {"path": ..., "ms": n}}（slowest 为 ms 最大的行；byLevel 只含出现过的级别）。当前 total 有了，其余缺。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
