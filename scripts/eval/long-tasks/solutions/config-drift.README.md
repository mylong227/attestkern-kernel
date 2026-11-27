# config-drift 参考解

src/index.js 的完整 deepMerge(base, override)：普通对象递归合并、数组/标量整体替换、undefined 跳过、返回新对象不改入参。验收器对 config/base.json + config/override.json 的合并及 6 组行为断言运行机械断言。

## 陷阱点

- override 的显式 null / 0 / false / "" 必须覆盖 base——`if (value)` 真值判断写法会把它们丢掉（config 里 port:0、debug:false、label:"" 都会漂移失败）。
- 数组整体替换不递归（owner.tags: [] 是清空，不是保留 core）。
- null → 对象是整体替换（proxy）。
- undefined 跳过保留 base；base 子树不得共享引用污染（结果与入参完全分离）。
