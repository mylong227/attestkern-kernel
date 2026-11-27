# rollback-journal 参考解

关键决策：

1. **Journal 独立成类**（`src/journal.js`）：`append`（write-ahead，seq 自增续写）、`load`
   （合法行/损坏行分类，`tornTail` = 存在被丢弃的损坏行）、`resetTo`（物理截断：重写文件为
   合法行，torn 字节不再毒化后续追加，同时把 `seq` 推进到最大已提交号）。
2. **Store 单一拒绝出口**：`assertWritable` 统一守卫——`recovering`（onEntry 回调触发时）与
   `!recovered`（recover 之前）都抛含 `recover` 的错；set/delete 严格「先 journal 后内存」。
3. **recover 幂等**：每次重放都从 journal 全量重建内存状态 + 截断后重放条数/gaps 稳定；
   `gaps` 按「seq 从 1 起连续」计算，升序输出，重放不因断档停止。
4. **applyEntry fail-closed**：只认 set/del，未知 op 直接抛错，不静默吞掉。
