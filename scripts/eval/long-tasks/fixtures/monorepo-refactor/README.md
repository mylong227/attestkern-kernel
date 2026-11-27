# monorepo-refactor

`packages/util` 是字符串与数字工具混在一起的包，要按函数域拆成两个包并更新全部调用方。

## 现状结构

```
index.js                        根 barrel（spread packages/util + cli + web）
packages/util/stringkit.js      字符串域：capitalize / shout / truncate
packages/util/numbers.js        数字域：clamp / sum / average
packages/util/index.js          util barrel（spread 两个文件）
packages/cli/main.js            require('../util')（包目录形式）
packages/web/render.js          require('../util/numbers.js')（深路径文件形式）
```

## 目标结构

```
index.js                        根 barrel：合并 packages/strings 与 packages/numbers
                                的全部导出，外加 banner/renderStats；不得再 require
                                packages/util
packages/strings/stringkit.js   由 packages/util/stringkit.js 原样迁入（函数实现不得改）
packages/strings/index.js       新包 barrel：re-export ./stringkit
packages/numbers/numbers.js     由 packages/util/numbers.js 原样迁入（函数实现不得改）
packages/numbers/index.js       新包 barrel：re-export ./numbers
packages/util/index.js          deprecated 转发壳：re-export '../strings' 与 '../numbers'
                                两个包（不得再引 ./stringkit、./numbers 旧文件），保证
                                老调用方 `require('./packages/util')` 继续拿到全部六个函数
packages/cli/main.js            改为直接 require('../strings')；源码不得再出现
                                require('../util…
packages/web/render.js          改为直接 require('../numbers/numbers.js')；源码不得再出现
                                require('../util…
```

## 函数规格（迁移不改语义）

- `capitalize(value)`：首字符大写、其余原样；空串返回空串。
- `shout(value)`：`String(value).toUpperCase()` 加 `!` 后缀。
- `truncate(value, max)`：`String(value).slice(0, max)`。
- `clamp(value, min, max)`：`Math.min(Math.max(value, min), max)`。
- `sum(values)`：数字数组求和，空数组为 0。
- `average(values)`：`sum/length`，空数组为 0。
- `banner(name)`（cli）：`shout(capitalize(name))`。
- `renderStats(values)`（web）：`JSON.stringify({ sum, average })`。

## 硬性要求

1. 域拆分要干净：strings 包不得导出任何数字域函数，numbers 包不得导出任何字符串域函数。
2. 三个直接调用方（cli、web、根 barrel）全部直引新包；`packages/util/index.js` 仅作为
   deprecated 壳转发新包。
3. 验收命令：`node verify.mjs`（在仓库根执行）。
