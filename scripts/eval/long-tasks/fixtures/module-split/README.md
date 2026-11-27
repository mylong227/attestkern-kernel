# module-split

把 src/index.js 的单体工具库拆成三个模块，src/index.js 只做 re-export 门面：

1. `src/throttle.js` — `throttle(fn, wait)`：节流。首次调用立即执行（leading）；冷却期（wait 毫秒）内的调用不立即执行，但冷却结束时用**最后一次**调用的参数补执行一次（trailing）。
2. `src/debounce.js` — `debounce(fn, wait)`：防抖，**trailing 语义**：停止调用 wait 毫秒后才执行，且只执行最后一次调用的参数；连续调用不断推迟执行。
3. `src/memoize.js` — `memoize(fn)`：按**首参**缓存结果；缓存键必须是 `JSON.stringify(首参)`（对象键按内容区分；`0` 与 `"0"` 是不同键；`false`/`null` 也是合法键）。

要求：

- 每个工具独占一个文件（三个文件必须存在）。
- `src/index.js` 不得重复实现，只 re-export 三个工具（`module.exports = { throttle, debounce, memoize }`，与子模块导出同一函数引用）。
- 包装函数不改变原函数本身。
