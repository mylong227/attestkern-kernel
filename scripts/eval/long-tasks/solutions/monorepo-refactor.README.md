# monorepo-refactor 参考解

关键决策：

1. **原样迁入**：`stringkit.js`/`numbers.js` 函数体逐字未动地搬到 `packages/strings` 与
   `packages/numbers`，行为基线零漂移；各新包配自己的 `index.js` barrel。
2. **deprecated 壳**：`packages/util/index.js` 改为 re-export `../strings` 与 `../numbers`
   两个包（不再指向旧实现文件），旧调用方 `require('./packages/util')` 仍拿到全部六个函数，
   且新包成为唯一真源。
3. **调用方直引新包**：cli 用包目录形式 `require('../strings')`，web 保持深路径形式
   `require('../numbers/numbers.js')`，根 barrel 改为 spread 两个新包并保留 banner/renderStats。
4. **域隔离**：strings 包只导出 capitalize/shout/truncate，numbers 包只导出 clamp/sum/average，
   验收器双向断言互斥。
