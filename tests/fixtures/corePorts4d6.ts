/**
 * 阶段4-d-6-b 端口夹具：组合根装配的五个安全端口实现，供 core 直接构造的测试注入。
 *
 * 全部实现无实例状态（`accumulator()` 每次返回新折叠器），跨测试共享不污染会话隔离。
 */
import { ContextTaintEvaluator } from '../../src/kernel/security/contextTaintEvaluator.ts';
import { CtaAttestationBuilder } from '../../src/kernel/security/ctaAttestationBuilder.ts';
import { DelegationChainVerifier } from '../../src/kernel/security/delegationChainVerifier.ts';
import { ConformalSnapshotIds } from '../../src/kernel/security/conformalSnapshotIds.ts';
import { ToolRiskScorerPort } from '../../src/kernel/security/toolRiskScorerPort.ts';

/** 污点评估端口（CTA 启用态必注入）。 */
export const taintEvaluator = new ContextTaintEvaluator();

/** CTA 信封构建端口（CTA 启用态必注入）。 */
export const ctaAttestationBuilder = new CtaAttestationBuilder();

/** 委托链复核端口（携带委托令牌必注入）。 */
export const delegationChain = new DelegationChainVerifier();

/** 共形快照 id 端口（有共形证据必注入）。 */
export const conformalSnapshotId = new ConformalSnapshotIds();

/** 风险评分端口（校准放行装配必注入）。 */
export const riskScorer = new ToolRiskScorerPort();
