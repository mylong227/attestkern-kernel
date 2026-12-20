
/**
 * 确定性上下文压缩（无第三方依赖）。
 *
 * 生态位：LLMLingua / LongLLMLingua / Selective Context 已证明上下文压缩能带来
 * 数量级收益（微软官方 20×；LongLLMLingua 延迟降低 1.4×–3.8×），但它们**需要模型权重**
 * 计算 token 自信息，在「运行时无第三方依赖」铁律下不可采用。
 *
 * 本模块提供**纯算法、无需任何模型**的确定性替代：
 * 只裁剪「确定的冗余」（空行、JSON 缩进、重复分片、超长输出中段、远古历史），
 * 不猜语义、不删事实，因此**零幻觉风险**且**幂等可证**。
 *
 * 三大定律（配机械测试）：
 *   1. 幂等  compress ∘ compress ≡ compress
 *   2. 单调  bytes(compress(x)) ≤ bytes(x)
 *   3. 保序  分片相对顺序不变（去重保留首次出现）
 *
 * OOP 收口：原模块级纯函数归拢为 `DeterministicCompressor` 类方法；保留全部原函数名
 * 作为门面（委托单例），既有调用点（src/kernel/context/index.ts、src/index.ts、
 * tests/unit/contextEfficiency.test.ts）无需改动。
 */

/** 上下文分片。 */
export type SegmentKind = 'system' | 'user' | 'assistant' | 'tool-result' | 'history';
