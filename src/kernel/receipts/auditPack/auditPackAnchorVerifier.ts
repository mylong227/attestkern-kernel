import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { AnchorVerificationStatus, ReceiptProblem } from "../../../contracts/ports/receipts/auditPack.ts";
import type { Rfc3161TrustInput } from "../anchors/rfc3161Verifier.ts";
import { Rfc3161Verifier } from "../anchors/rfc3161Verifier.ts";
import type { AnchorOutcome } from "../auditPack/anchorOutcome.ts";
import { AuditPackChecks } from './auditPackChecks.ts';

/** 汇总一条回执的全部锚定结论；TSA 验证器由构造注入。 */
export class AuditPackAnchorVerifier {
  public constructor(private readonly timestamp: Pick<Rfc3161Verifier, 'verify'>) {}

  /**
   * 汇总一条回执的锚定验证结论（每个 anchor 都调用一次 `Rfc3161Verifier.verify`）。
   *
   * 口径：
   *  - 没有锚 ⇒ `ANCHOR_MISMATCH` 之外的 `NOT_ANCHORED`（合规档必填）；
   *  - 载荷不可规范化 ⇒ 无法重算 imprint，按 `malformed` 如实判不可验证（已另记 NOT_CANONICAL）；
   *  - 有多个锚时**全部**必须验证通过，`anchored` 才为 true（不挑一个 OK 的就放行）；
   *  - `ots` 等没有验签器的类型 ⇒ `ANCHOR_UNVERIFIED`（存在但未证明，绝不判锚定）。
   *
   * @param receipt 回执（只读 payload 与 anchors）。
   * @param seq 回执序号（问题码定位用）。
   * @param anchorTrust 可选的 TSA 信任输入。
   * @returns 聚合结论。
   */
  public verify(
    receipt: ActionReceipt,
    seq: number,
    anchorTrust: Rfc3161TrustInput | undefined,
  ): AnchorOutcome {
    const anchors = receipt.anchors;
    if (anchors.length === 0) {
      return {
        verified: false,
        containsDigest: false,
        status: 'none',
        genTime: undefined,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'NOT_ANCHORED',
            seq,
            detail: `无外部锚定——不满足合规档（锚定必填），如实判不合规`,
          },
        ],
        unproven: ['anchor:none'],
      };
    }
    const canonical = AuditPackChecks.canonicalOf(receipt.payload);
    if (canonical === undefined) {
      return {
        verified: false,
        containsDigest: false,
        status: 'malformed',
        genTime: undefined,
        signerFingerprint: undefined,
        problems: [
          {
            code: 'ANCHOR_MALFORMED',
            seq,
            detail: `载荷不可规范化，无法重算 messageImprint——锚定不可验证（另见 NOT_CANONICAL）`,
          },
        ],
        unproven: [`anchor:payload-unavailable(不可验证)`],
      };
    }
    const payload = Buffer.from(canonical, 'utf8');
    const problems: ReceiptProblem[] = [];
    const unproven: string[] = [];
    const statuses: AnchorVerificationStatus[] = [];
    const contains: boolean[] = [];
    const genTimes: string[] = [];
    const fingerprints: string[] = [];
    for (const [index, anchor] of anchors.entries()) {
      const label = anchors.length > 1 ? `锚[${String(index + 1)}]` : `锚`;
      if (anchor.kind !== 'rfc3161') {
        statuses.push('unsupported');
        contains.push(false);
        problems.push({
          code: 'ANCHOR_UNVERIFIED',
          seq,
          detail: `${String(label)}：kind=${String(anchor.kind)} 尚无验签器（本复核器只实现 RFC 3161）——锚定未证明`,
        });
        unproven.push(`anchor:${String(anchor.kind)}(无验签器)`);
        continue;
      }
      const verdict = this.timestamp.verify(
        anchor.token,
        payload,
        anchorTrust === undefined
          ? anchor.nonce === undefined
            ? {}
            : { expectedNonce: anchor.nonce }
          : { ...(anchor.nonce !== undefined ? { expectedNonce: anchor.nonce } : {}), trust: anchorTrust },
      );
      statuses.push(verdict.status);
      contains.push(verdict.imprintMatched);
      if (verdict.genTime !== undefined) genTimes.push(verdict.genTime);
      if (verdict.signerFingerprint !== undefined) fingerprints.push(verdict.signerFingerprint);
      for (const problem of verdict.problems) {
        problems.push({ code: problem.code, seq, detail: `${String(label)}：${String(problem.detail)}` });
      }
      if (verdict.status !== 'verified') {
        unproven.push(`anchor:${verdict.status}(${verdict.statusName})`);
      }
    }
    const verified = statuses.length > 0 && statuses.every((status) => status === 'verified');
    const containsDigest = contains.length > 0 && contains.every((matched) => matched);
    // 状态归并：verified ⇒ 'verified'；否则取首个非 verified 的状态；无状态 ⇒ 'malformed'。
    // 三种取值都由可达输入决定（空锚列表 / 部分失败 / 全部通过），不留 `??` 的结构分支。
    let status: AnchorVerificationStatus = 'malformed';
    if (verified) {
      status = 'verified';
    } else {
      const firstUnverified = statuses.find((entry) => entry !== 'verified');
      if (firstUnverified !== undefined) status = firstUnverified;
    }
    const genTime = genTimes[0];
    const signerFingerprint = fingerprints[0];
    if (verified) {
      problems.push({
        code: 'ANCHOR_VERIFIED',
        seq,
        detail:
          `RFC 3161 令牌已验证：messageImprint 匹配 + CMS 签名在给定 TSA 信任输入下有效` +
          // 结构不可达：Rfc3161Verifier 的 `verified` 结论由定义必带 genTime 与
          // signerFingerprint；这里的空串分支只是 `genTimes[0]` 的类型收窄。
          /* v8 ignore next 2 */
          (genTime !== undefined ? `（genTime=${String(genTime)}）` : '') +
          (signerFingerprint !== undefined ? `，signer=${String(signerFingerprint)}` : ''),
      });
    }
    return {
      verified,
      containsDigest,
      status,
      genTime,
      signerFingerprint,
      problems,
      unproven,
    };
  }
}
