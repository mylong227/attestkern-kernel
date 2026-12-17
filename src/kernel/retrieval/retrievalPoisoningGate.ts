import type { GateCandidate } from '../../contracts/ports/retrieval/gateCandidate.ts';
import type { RetrievalGatePolicy } from '../../contracts/ports/retrieval/retrievalGatePolicy.ts';
import type { RetrievalGateProblemCode } from '../../contracts/ports/retrieval/retrievalGateProblemCode.ts';
import type { RetrievalGateVerdict } from '../../contracts/ports/retrieval/retrievalGateVerdict.ts';
import type { InjectionScan } from '../security/promptInjectionGuard/injectionScan.ts';
import { PromptInjectionGuard } from '../security/promptInjectionGuard.ts';

/**
 * 检索期投毒闸门（ASI06 / MINJA 防御的内核侧形态）。
 *
 * 对每条候选做五级 fail-closed 判定：墓碑 → 过期 → 空文本 → 不可信来源 → 注入扫描。
 * 任一级命中即丢弃，不进入情境化/融合/注入。注入扫描复用 {@link PromptInjectionGuard}
 * 单一真源；信任边界靠 `trust` 标注与来源档，不靠文本过滤本身（provenance 只证来源不证内容安全）。
 *
 * 无状态、无 IO、逐次传 policy/now，确定性——同输入同输出。
 */
export class RetrievalPoisoningGate {
  /** 缺省策略：最严档、拒 untrusted。 */
  public static readonly DEFAULT_POLICY: RetrievalGatePolicy = {
    tier: 'memory',
    rejectUntrusted: true,
  };

  /** 对一组候选逐条裁决；返回与输入等长、同序的裁决数组。 */
  public static screen(
    candidates: readonly GateCandidate[],
    policy: RetrievalGatePolicy = RetrievalPoisoningGate.DEFAULT_POLICY,
    nowMs: number = Date.now(),
  ): readonly RetrievalGateVerdict[] {
    return candidates.map((candidate) => RetrievalPoisoningGate.judge(candidate, policy, nowMs));
  }

  /** 只保留通过闸门的候选 id（供融合/注入层过滤）。 */
  public static keepIds(
    candidates: readonly GateCandidate[],
    policy: RetrievalGatePolicy = RetrievalPoisoningGate.DEFAULT_POLICY,
    nowMs: number = Date.now(),
  ): readonly string[] {
    return RetrievalPoisoningGate.screen(candidates, policy, nowMs)
      .filter((verdict) => verdict.keep)
      .map((verdict) => verdict.id);
  }

  private static judge(
    candidate: GateCandidate,
    policy: RetrievalGatePolicy,
    nowMs: number,
  ): RetrievalGateVerdict {
    const rejected = (code: RetrievalGateProblemCode, injectionScore: number): RetrievalGateVerdict => ({
      id: candidate.id,
      keep: false,
      codes: [code],
      injectionScore,
    });
    if (candidate.tombstonedAt !== undefined) return rejected('tombstoned', 0);
    if (RetrievalPoisoningGate.isExpired(candidate.expiresAt, nowMs)) return rejected('expired', 0);
    if (candidate.text.trim() === '') return rejected('empty-text', 0);
    if (policy.rejectUntrusted !== false && candidate.trust === 'untrusted') {
      return rejected('untrusted-source', 0);
    }
    const scan: InjectionScan = PromptInjectionGuard.scanForInjection(
      candidate.text,
      policy.tier ?? 'memory',
      policy.thresholds,
    );
    if (scan.score < 0) return rejected('scan-error', scan.score);
    if (scan.blocked) return rejected('injection-detected', scan.score);
    return { id: candidate.id, keep: true, codes: [], injectionScore: scan.score };
  }

  private static isExpired(expiresAt: string | undefined, nowMs: number): boolean {
    if (expiresAt === undefined) return false;
    const exp = Date.parse(expiresAt);
    return !Number.isFinite(exp) || exp <= nowMs;
  }
}
