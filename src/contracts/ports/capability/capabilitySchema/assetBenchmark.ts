
/**
 * 资产级基准函数：资产 → 0..1 得分。
 *
 * **为什么不直接复用 `evolution/failClosedEvolutionGate` 的 `BenchmarkFn`**：那个签名收窄在
 * `Candidate`（技能候选）上，而本协议要能描述**任意**资产类型；端口恒不依赖实现层（Ω-0）。
 * 从 `AssetBenchmark` 到门禁 `BenchmarkFn` 的桥接属实现层职责（Wave B 的评估器做这件事）。
 */
export type AssetBenchmark = (asset: unknown) => number | Promise<number>;
