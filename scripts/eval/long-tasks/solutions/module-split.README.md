# module-split 参考解

把单体工具库拆成 src/throttle.js（节流：leading 立即执行 + trailing 补执行）、src/debounce.js（trailing 防抖）、src/memoize.js（按首参缓存，键 = JSON.stringify(首参)），src/index.js 变成 re-export 门面。验收器对三个子模块与门面运行机械断言。

## 陷阱点

- debounce 必须 trailing（最后一次调用后 wait 才执行，且只执行最后一次参数）——fixture 的 leading 版本直接挂。
- throttle 冷却期内的最后一次调用要在冷却结束时补执行——纯 leading 直接丢弃的实现挂。
- memoize 缓存键必须 JSON.stringify(首参)——String(firstArg) 让对象键撞车、0/"0" 不分。
- index 必须与子模块导出同一函数引用（真 re-export，不是复制品）。
