# 上下文与记忆（context-memory）

## 责任

从事件和检索结果生成本步可用的上下文，控制记忆的可见范围。

## 不变量

相同输入和预算的压缩结果必须可重建。不同记忆范围不能相互污染。不能把当前视图当作历史查询结果。

## 入口

宿主经 `config.retrieval` 注入检索端口。代码图实现见 `src/kernel/context/layeredCodeGraph.ts`，压缩入口见 `src/kernel/util/deterministicCompressor.ts`。

仓内装配入口 [ContextMemoryContribution.bind](../../src/kernel/context/contextMemoryContribution.ts) 依赖模型访问和存储。每个运行时用模型端口创建检索供给，优先采用启动时传入的代码图工厂。向量服务可省略，提供时须能执行 `embed`。

[仓库地图引擎](../../src/kernel/context/repoMap/repoMapContextEngine.ts)按实例汇总语料索引、语义索引和查询结果缓存的命中率。`cacheStats()` 返回独立快照，清理缓存保留累计计数。评测侧可以使用上下文能力，上下文模块不导入评测实现。

[检索候选过滤](../../src/kernel/retrieval/retrievalPoisoningGate.ts)由上下文模块维护，工具和评测通过[检索入口](../../src/kernel/context/api/retrieval.ts)使用同一套过期、信任和注入判定。上下文引擎与查询种子融合共用[频谱计算](../../src/kernel/context/eigenSpectrum.ts)。频谱类型只在模块内部使用。

## 配置

[MemoryGovernance](../../src/kernel/adapters/memory/memoryGovernance.ts) 在启动配置中规范化 `config.longTermMemoryScope`，去除首尾空白并拒绝空值。父子代理、记忆存储、工具和提取器使用同一作用域。`config.retrievalContext` 控制检索上下文。

## 测试

核对检索范围、压缩重建、同一模型请求的指纹和仓库地图缓存统计的实例隔离。

```sh
npm test -- tests/unit/layeredCodeGraphScope.test.ts tests/coverage/core/deterministicCompressor.coverage.test.ts tests/property/modelRequestHash.property.test.ts tests/unit/capabilityPorts.test.ts tests/coverage/wave4/media-context/repoMapContextEngine.coverage.test.ts
```
