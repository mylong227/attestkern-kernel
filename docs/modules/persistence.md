# 存储与恢复（persistence）

## 责任

持久化会话事件，支持读取、增量追加与恢复。

## 不变量

实现声明原子追加时，旧前缀必须逐项一致。同一前缀的并发写入不能彼此覆盖，失败后保留已写入的事件。

## 入口

从顶层通过 `StoragePort` 注入。内存实现见 `src/kernel/adapters/storage/memoryStorage.ts`。使用可选能力前检查后端声明。

仓内装配入口 [StorageContribution.bind](../../src/kernel/adapters/storage/storageContribution.ts) 直接绑定宿主存储，无前置模块。读写是最低要求，声明 `atomicAppend` 为真时必须有 `append`。可选会话锁与关闭方法在启动时检查，装配不转移资源所有权。

[SessionStorageInstaller](../../src/kernel/adapters/storage/install/sessionStorageInstaller.ts) 为隔离子任务重建 JSONL 或 SQLite 存储。JSONL 的会话目录可存放附件，SQLite 的库文件不能作为附件目录。宿主注入的其他存储保持原引用，子代只负责关闭自己创建的存储。见[子任务存储测试](../../tests/coverage/wave7/autonomy/subagent.coverage.test.ts)。

[EffectJournal](../../src/kernel/adapters/storage/effectJournal.ts) 的记录格式、效果分类和对账结果归存储适配器维护。内核通过 [EffectJournalPort](../../src/contracts/ports/runtime/effectJournal/effectJournalPort.ts) 记录工具调用及结果。恢复任务时，内核依据 [EffectState](../../src/contracts/ports/runtime/effectJournal/effectState.ts) 判断重放是否可能重复产生副作用。

## 配置

通过 `storage` 选择后端。`MemoryStorage` 只在当前实例保存数据。需要跨进程恢复时选择持久化后端并配置独占写入或会话租约。

## 测试

检查前缀冲突、并发追加、同名会话隔离和恢复时的租约约束。

```sh
npm test -- tests/property/storageAppend.property.test.ts tests/integration/sessionIntegrity.test.ts tests/unit/capabilityPorts.test.ts
```
