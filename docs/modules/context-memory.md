# 上下文与记忆（context-memory）

## 责任

从事件和检索结果生成本步可用的上下文，控制记忆的可见范围。

## 不变量

相同输入和预算的压缩结果必须可重建。不同记忆范围不能相互污染。不能把当前视图当作历史查询结果。

## 入口

宿主经 `config.retrieval` 注入检索端口。代码图实现见 `src/kernel/context/layeredCodeGraph.ts`，压缩入口见 `src/kernel/util/deterministicCompressor.ts`。

## 配置

`config.longTermMemoryScope` 指定记忆范围，`config.retrievalContext` 控制检索上下文。显式传入空白范围会被拒绝。

## 测试

核对检索范围、压缩重建和同一模型请求的指纹。

```sh
npm test -- tests/unit/layeredCodeGraphScope.test.ts tests/coverage/core/deterministicCompressor.coverage.test.ts tests/property/modelRequestHash.property.test.ts
```
