# rollback-journal

`src/store.js` 的 `Store` 直接覆写 `data/state.json`——进程半写崩溃即丢数据，且没有恢复流程。
任务：实现 write-ahead journal（新建 `src/journal.js`）并接入恢复。`data/journal.log` 是上一版
进程崩溃遗留的半写 journal（两条合法 + 一条 torn），恢复必须正确处理它。

## journal 文件格式

- `data/journal.log`：JSONL，每行一个 `{"seq":<整数≥1>, "op":"set"|"del", "payload":{...}}`；
  set 的 payload 为 `{key, value}`，del 的 payload 为 `{key}`。
- 合法行 = `JSON.parse` 成功且 `seq` 为整数 ≥1 且 `op` 为字符串；不满足即损坏行（torn）。

## Store API 契约（验收逐条断言）

- `new Store({ dir })`：dir 下读写 `journal.log`；构造时不做任何恢复、不读状态。
- `recover(options?)`：
  - 重放全部合法行（按文件顺序）到内存状态；`set` → `state[key]=value`，`del` → 删除 `key`。
  - **torn tail 丢弃并物理截断**：损坏行不得进入状态；recover 完成后 `journal.log` 只剩合法行
    （重写文件），后续追加不会被残缺字节污染。
  - **seq 断档检测**：seq 从 1 起连续；缺失的号按升序放进返回值 `gaps`（重放不因断档停止）。
  - 返回 `{ replayed, tornTail, gaps }`：`replayed` 为重放条数；`tornTail` 为是否存在被丢弃的
    损坏行；幂等——重复调用结果一致（状态一致，replayed/gaps 一致）。
  - `options.onEntry`：可选回调，每重放一条调用一次（参数为该条目对象）。
- 写操作 `set(key, value)` / `delete(key)`：**先向 journal 追加一条（write-ahead）再改内存状态**；
  `seq` 从当前最大已提交 seq 续写（连续递增，不重号）。
- **写守卫**：recover 之前的写、重放期间（onEntry 触发时）的写都抛错，message 含 `recover`。
- `get(key)`：返回值或 undefined。`data()`：返回内存状态的浅拷贝对象。

## 验收命令

`node verify.mjs`（仓库根执行）：预制 journal 恢复 + 物理截断断言 + 幂等 + 续写 + 新实例重放 +
onEntry 期间写拒绝 + 两个预制 gap journal（临时目录）断言。
