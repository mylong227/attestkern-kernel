# 上下文与记忆（context-memory）

## 责任

从事件和检索结果生成本步可用的上下文，控制记忆的可见范围。

## 不变量

相同输入和预算的压缩结果必须可重建。不同记忆范围不能相互污染。不能把当前视图当作历史查询结果。

## 入口

宿主经 `config.retrieval` 注入检索端口。代码图实现见 `src/kernel/context/layeredCodeGraph.ts`，每步的上下文由[上下文组装器](../../src/kernel/context/contextAssembler.ts)构建。组合根从[压缩装配入口](../../src/kernel/context/install/compaction.ts)取得 `ContextCompactor`。

[压缩游标](../../src/kernel/context/compaction/compactionStateCodec.ts)的指纹缓存由各压缩器独立持有。同一实例内，工具调用参数变化时应替换 `toolCalls` 数组。[确定性压缩器](../../src/kernel/context/compaction/deterministicCompressor.ts)分别缓存文本裁剪和字节计量结果。每张表最多 1024 项，键合计最多 1,048,576 个 UTF-16 码元，单键超过 262,144 个码元时跳过缓存。

仓内装配入口 [ContextMemoryContribution.bind](../../src/kernel/context/contextMemoryContribution.ts) 依赖模型访问和存储。每个运行时用模型端口创建检索供给，优先采用启动时传入的代码图工厂。向量服务可省略，提供时须能执行 `embed`。

[仓库地图引擎](../../src/kernel/context/repoMap/repoMapContextEngine.ts)按实例汇总语料索引、语义索引和查询结果缓存的命中率。`cacheStats()` 返回独立快照，清理缓存保留累计计数。评测侧可以使用上下文能力，上下文模块不导入评测实现。

[检索候选过滤](../../src/kernel/retrieval/retrievalPoisoningGate.ts)由上下文模块维护，工具和评测通过[检索入口](../../src/kernel/context/api/retrieval.ts)使用同一套过期、信任和注入判定。上下文引擎与查询种子融合共用[频谱计算](../../src/kernel/context/eigenSpectrum.ts)。频谱类型只在模块内部使用。

## 配置

[上下文配置切片](../../src/kernel/config/slices/contextSettingsSlice.ts) 在启动时去除 `config.longTermMemoryScope` 的首尾空白并拒绝空值。作用域只能由宿主传入，父子代理、记忆存储、工具和提取器使用同一值。

文件中的 `context` 分组与 SDK 共用三段校验规则。`contextPolicy` 控制降档和缓存命中率阈值，`retrievalContext` 控制历史检索，`semanticRecall` 控制语义召回。显式 `mode` 优先，未指定时才检查启动环境快照中的 `ATTESTKERN_SEMANTIC_RECALL=1`，否则采用出厂设置。

## 测试

核对检索范围、[压缩游标隔离](../../tests/unit/compactionInvariant.test.ts)、[缓存预算与淘汰顺序](../../tests/unit/deterministicCompressorCache.test.ts)、同一模型请求的指纹和仓库地图缓存统计的实例隔离。

```sh
npm test -- tests/unit/layeredCodeGraphScope.test.ts tests/coverage/core/deterministicCompressor.coverage.test.ts tests/property/modelRequestHash.property.test.ts tests/unit/capabilityPorts.test.ts tests/coverage/wave4/media-context/repoMapContextEngine.coverage.test.ts
```
