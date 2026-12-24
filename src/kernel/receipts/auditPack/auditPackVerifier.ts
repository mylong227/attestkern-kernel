import { HashChain } from "../../util/api/chain.ts";
import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { ArtifactReader } from "../../../contracts/ports/receipts/artifactReader.ts";
import type { AnchorVerificationStatus, AuditPack, AuditPackExpectation, AuditPackVerdict, ReceiptProblem, ReceiptProblemCode, ReceiptVerdict } from "../../../contracts/ports/receipts/auditPack.ts";
import type { SignedReceiptSummary } from '../../../contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import { Ed25519PublicKey } from "../../../foundation/ed25519PublicKey.ts";
import { ErrorMessage } from "../../../foundation/errorMessage.ts";
import { Shape } from '../../../foundation/shape/shape.ts';
import { AuditPackShapes } from './auditPackShapes.ts';
import type { Rfc3161TrustInput } from "../anchors/rfc3161Verifier.ts";
import { Rfc3161Verifier } from "../anchors/rfc3161Verifier.ts";
import type { AnchorOutcome } from "../auditPack/anchorOutcome.ts";
import type { AuditArchiveVerdict } from "../auditPack/auditArchiveVerdict.ts";
import type { TrustStore } from "../auditPack/trustStore.ts";
import type { VerifyOneContext } from "../auditPack/verifyOneContext.ts";
import { Jcs } from "../../../foundation/jcs.ts";
import { EnvelopeSignature } from "../envelopeSignature.ts";
import { ReceiptChain } from "../receiptChain.ts";
import { DurableJsonlAppender } from "../../util/api/jsonl.ts";

/** 审计包复核实例服务：verifyFile 的工作流经构造注入 ArtifactReader；纯算法委托静态 helper。 */
export class AuditPackVerifier {
  /** 工件读取端口（构造注入，默认由组合根提供 fs 实现）。 */
  private readonly reader: ArtifactReader;

  private readonly timestamp: Pick<Rfc3161Verifier, 'verify'>;

  public constructor(reader: ArtifactReader, timestamp: Pick<Rfc3161Verifier, 'verify'> = Rfc3161Verifier) {
    this.reader = reader;
    this.timestamp = timestamp;
  }
  /** 锚定类问题码：只压合规档（`compliant`），不翻结构层 `ok`。 */
  private static readonly ANCHOR_PROBLEM_CODES: ReadonlySet<ReceiptProblemCode> = new Set([
    'NOT_ANCHORED',
    'ANCHOR_MISMATCH',
    'ANCHOR_UNVERIFIED',
    'ANCHOR_MALFORMED',
    'ANCHOR_IMPRINT_MISMATCH',
    'ANCHOR_SIGNATURE_INVALID',
    'ANCHOR_UNTRUSTED',
    'ANCHOR_UNSUPPORTED_HASH',
    'ANCHOR_NONCE_MISMATCH',
    'ANCHOR_TIME_INVALID',
    'ANCHOR_REVOKED',
    'ANCHOR_VERIFIED',
  ]);

  /**
   * 回执信封的形状守卫（fail-closed：形状非法 ⇒ MALFORMED_PACK，不抛裸异常）。
   *
   * 复核器是公开 API、且工作台 `/api/audit/verify` 直接喂外部 JSON——裸解引用会把
   * 客户端错误变成 500。形状检查只做**结构**，语义仍由 verifyOne 判定。
   */
  private static isReceiptShape(value: unknown): value is ActionReceipt {
    return AuditPackShapes.receiptShape(value);
  }

  /**
   * 尝试把不可信载荷规范化；不可规范（NaN/Infinity/超深嵌套/循环…）时返回 undefined。
   *
   * 复核器是公开 API 且被工作台 `/api/audit/verify` 直接喂外部 JSON——`Jcs.serialize`
   * 对畸形值抛 `JcsError`，裸抛会穿透「形状守卫 → 语义复核」分层，把客户端错误变成 500。
   * 故此处把「能否规范化」收敛为可判定的布尔信号（2026-11-07 审计 P0）。
   *
   * @param value 待规范化的不可信值。
   * @returns 规范 JSON 文本；不可规范化时为 undefined。
   */
  private static canonicalOf(value: unknown): string | undefined {
    try {
      return Jcs.serialize(value);
    } catch {
      return undefined;
    }
  }

  /** 重算 payload 的 JCS 字节并比哈希；同时检查信封内 payload 是规范形态。 */
  private static hasCanonicalForm(receipt: ActionReceipt): boolean {
    // 规范形态检查：重放 JCS→parse→JCS 必须不动（幂等 ⇒ 包内 payload 没有被非规范改写）。
    const canonical = AuditPackVerifier.canonicalOf(receipt.payload);
    if (canonical === undefined) {
      return false;
    }
    try {
      const round: unknown = JSON.parse(canonical) as unknown;
      return AuditPackVerifier.canonicalOf(round) === canonical;
      // 结构不可达：`canonical` 是 `Jcs.serialize` 的产物（合法 JSON），JSON.parse 不会再抛。
      /* v8 ignore next 3 */
    } catch {
      return false;
    }
  }

  /**
   * 复核一条回执（链内上下文由 verify 提供）。
   * @param receipt 回执。
   * @param context 前驱哈希、期望序号、回执/TSA 信任输入。
   * @returns 该条的 verdict + 追加问题。
   */
  private verifyOne(
    receipt: ActionReceipt,
    context: VerifyOneContext,
  ): { verdict: ReceiptVerdict; problems: ReceiptProblem[] } {
    const problems: ReceiptProblem[] = [];
    const seq = receipt.payload.seq;
    const push = (code: ReceiptProblemCode, detail: string): void => {
      problems.push({ code, seq, detail });
    };

    // 1) seq 连续
    if (seq !== context.expectedSeq) {
      push('SEQ_GAP', `期望序号 ${String(context.expectedSeq)}，读到 ${String(seq)}`);
    }
    // 1b) 签发方标签（2026-11-11 审计 P2：合法链重贴 issuer 标签此前判「结构完好」）
    if (context.expectedIssuerId !== undefined && receipt.payload.issuerId !== context.expectedIssuerId) {
      push(
        'ISSUER_MISMATCH',
        `回执签发方与期望 issuer 不一致：期望 ${context.expectedIssuerId}，载荷 ${String(receipt.payload.issuerId)}——重贴标签检出`,
      );
    }
    // 2) 前驱链接
    const chainOk = HashChain.equal(receipt.payload.previousReceiptHash, context.previousHash);
    if (!chainOk) {
      push(
        'CHAIN_BREAK',
        `previousReceiptHash 应为 ${String(context.previousHash.slice(0, 12))}…，读到 ${String(receipt.payload.previousReceiptHash.slice(0, 12))}…`,
      );
    }
    // 3) 规范形态与哈希重算
    const isCanonical = AuditPackVerifier.hasCanonicalForm(receipt);
    if (!isCanonical) {
      push('NOT_CANONICAL', `payload 不是 JCS 幂等形态（被非规范化改写）`);
    }
    // 4) 签名（有信任根才查；没查绝不报 checked）
    let signatureChecked = false;
    let signatureValid: boolean | null = null;
    if (receipt.signature !== null) {
      // alg 字段必须与实际验签算法一致（2026-11-11 审计 P3）：验签恒走 Ed25519，
      // 声明 ES256 的信封不该被验过——算法标签不能形同虚设。
      if (receipt.signature.alg !== 'EdDSA') {
        signatureChecked = true;
        signatureValid = false;
        push('SIGNATURE_INVALID', `签名算法声明 ${String(receipt.signature.alg)} 与实际验签算法 EdDSA 不符——算法标签不可信`);
      } else {
        const publicKey = context.trustStore?.[receipt.signature.kid];
        if (publicKey !== undefined) {
          signatureChecked = true;
          try {
            const valid = Ed25519PublicKey.verifyMaterial(
              EnvelopeSignature.signedBytesOf(receipt.payload, receipt.signature),
              receipt.signature.value,
              typeof publicKey === 'string' ? publicKey : Buffer.from(publicKey),
            );
            signatureValid = valid;
            if (!valid) push('SIGNATURE_INVALID', `kid=${String(receipt.signature.kid)} 验签失败`);
          } catch (error) {
            signatureValid = false;
            push(
              'SIGNATURE_INVALID',
              `验签异常：${String(ErrorMessage.of(error))}`,
            );
          }
        } else {
          signatureValid = null;
          problems.push({
            code: 'UNPROVEN_ORIGIN',
            seq,
            detail: `签名存在但信任根没有 kid=${String(receipt.signature.kid)} 的公钥——来源未证明`,
          });
        }
      }
    }
    // 5) 锚定（合规档必填）：交给 Rfc3161Verifier 真实解析并验签。
    // 2026-11-08 审计 P2 的后续（锚定 ≠ base64 子串包含）：
    //  - `anchorTokenContainsDigest` = 令牌 TSTInfo.messageImprint 是否等于本回执载荷摘要
    //    （真实重算；伪造/畸形令牌没有 imprint ⇒ false）；
    //  - `anchored` 只认「imprint 匹配 + CMS 签名在调用方 TSA 信任输入下验证通过」；
    //  - 锚定类问题码只压合规档，不翻结构层 `ok`（真回执可以没有可验证的锚）。
    const anchorOutcome = this.verifyAnchors(receipt, seq, context.anchorTrust);
    problems.push(...anchorOutcome.problems);
    const unproven: string[] = [...anchorOutcome.unproven];
    if (receipt.signature === null) {
      unproven.push(`signature:null(未签名——签发方无信任根)`);
    }

    const verdict: ReceiptVerdict = {
      seq,
      receiptId: receipt.payload.receiptId,
      chainOk: chainOk && isCanonical,
      signatureChecked,
      signatureValid,
      anchored: anchorOutcome.verified,
      anchorVerified: anchorOutcome.verified,
      anchorTokenContainsDigest: anchorOutcome.containsDigest,
      anchorStatus: anchorOutcome.status,
      ...(anchorOutcome.genTime !== undefined ? { anchorGenTime: anchorOutcome.genTime } : {}),
      ...(anchorOutcome.signerFingerprint !== undefined
        ? { anchorSignerFingerprint: anchorOutcome.signerFingerprint }
        : {}),
      unproven,
    };
    return { verdict, problems };
  }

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
  private verifyAnchors(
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
    const canonical = AuditPackVerifier.canonicalOf(receipt.payload);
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

  /** 包级形状非法时的统一结论（ok/compliant 双 false，问题码可机读）。 */
  private static malformed(detail: string): AuditPackVerdict {
    return {
      ok: false,
      receiptCount: 0,
      compliant: false,
      signatureChecked: false,
      commitmentChecked: false,
      problems: [{ code: 'MALFORMED_PACK', seq: 0, detail }],
      verdicts: [],
    };
  }

  /**
   * 带外承诺材料形状守卫（R4/p04-3）。
   *
   * 接受两种形态：裸承诺 `{receiptCount,tailHash,issuerId?}` 与已签名摘要
   * `{summary,signature}`（后者按 `'summary'` 键判别，与 {@link verify} 同一判别式）。
   * @param value 调用方给出的期望值。
   * @returns 形状合法时为 true（深一层的签名有效性仍由 verifySummarySignature 判）。
   */
  private static isExpectationMaterial(value: unknown): boolean {
    if (!Shape.isObject(value)) return false;
    return Object.hasOwn(value, 'summary')
      ? AuditPackShapes.signedSummaryShape(value)
      : AuditPackShapes.expectationShape(value);
  }

  /**
   * 校验已签名摘要（对 `JCS(summary)` 的 Ed25519/ES256 签名）。
   * @param signed 已签名摘要。
   * @param trustStore 信任根（kid → 公钥）；缺省时签名只能标「未查」。
   * @param problems 问题收集器。
   * @returns 签名是否被检查、是否验证通过（调用方据此填 `commitmentChecked`）。
   */
  private static verifySummarySignature(
    signed: SignedReceiptSummary,
    trustStore: TrustStore | undefined,
    pushProblem: (problem: ReceiptProblem) => void,
  ): { readonly checked: boolean; readonly valid: boolean } {
    const signature = signed.signature;
    // 2026-12-12 CR2 M3：算法标签必须与验签实现一致（形状允许 ES256；本方法只做 Ed25519）。
    if (signature.alg !== 'EdDSA') {
      pushProblem({
        code: 'SIGNATURE_INVALID',
        seq: 0,
        detail: `摘要签名算法标签非 EdDSA（${String(signature.alg)}）——算法标签不能形同虚设`,
      });
      return { checked: true, valid: false };
    }
    const keyMaterial = trustStore?.[signature.kid];
    if (keyMaterial === undefined) {
      pushProblem({
        code: 'UNPROVEN_ORIGIN',
        seq: 0,
        detail: `摘要签名存在但信任根没有 kid=${String(signature.kid)} 的公钥——来源未证明`,
      });
      return { checked: false, valid: false };
    }
    try {
      const valid = Ed25519PublicKey.verifyMaterial(
        EnvelopeSignature.signedBytesOf(signed.summary, signature),
        signature.value,
        typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
      );
      if (!valid) {
        pushProblem({
          code: 'SIGNATURE_INVALID',
          seq: 0,
          detail: `摘要签名验证失败（kid=${String(signature.kid)}）——摘要被改或签名不匹配`,
        });
      }
      return { checked: true, valid };
    } catch (error) {
      pushProblem({
        code: 'SIGNATURE_INVALID',
        seq: 0,
        detail: `摘要验签异常：${String(ErrorMessage.of(error))}`,
      });
      return { checked: true, valid: false };
    }
  }

  /**
   * 离线复核一个审计包（零出网）。
   *
   * 信任边界（2026-11-08 审计 P1）：不给 `expected` 时只做**结构/链自洽**复核；
   * 尾条改写/尾截断、以及「整体重算后自洽的伪造包」都不可检出——那需要调用方从带外
   * 可信通道拿到的承诺（条数 + 尾哈希）或真实验签/锚定。
   *
   * @param pack 审计包。
   * @param trustStore 可选信任根（kid → 公钥）；给出时签名摘要会被真正验签。
   * @param expected 可选带外承诺：`{receiptCount, tailHash}` 或签发方产出的 `SignedReceiptSummary`。
   * @param anchorTrust 可选 TSA 信任输入（SPKI PEM 或证书 PEM，复核方带外提供）；
   *   给出时 RFC 3161 锚定会验 CMS 签名，缺省则锚定最多只能到 `ANCHOR_UNTRUSTED`。
   * @returns 整包结论（`compliant` = 链完整 + 全部锚定被验证 + 签名全部被检查且有效；空包恒 ok:false）。
   */
  public verify(
    pack: AuditPack,
    trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary,
    anchorTrust?: Rfc3161TrustInput,
  ): AuditPackVerdict {
    // 公开 API 的运行时兜底：TS 调用方受类型保护，JS/HTTP 调用方不受——形状非法必须 fail-closed。
    if (!Shape.isObject(pack) || !Array.isArray(pack.receipts)) {
      return AuditPackVerifier.malformed(`审计包必须是 {receipts: ActionReceipt[]}（收到 null/非数组）`);
    }
    // R4/p04-3：`expected` 同属公开入口的不可信材料——旧实现直接 `'summary' in expected`
    // 与 `expectation.tailHash.slice`，传 null / 缺 tailHash 即抛裸 TypeError（工作台
    // `/api/audit/verify` 会把客户端错误变成 500）。畸形统一归 MALFORMED_PACK。
    if (expected !== undefined && !AuditPackVerifier.isExpectationMaterial(expected)) {
      return AuditPackVerifier.malformed(
        `expected 形状非法：须为 {receiptCount,tailHash,issuerId?} 或 {summary,signature}（拒绝裸解引用）`,
      );
    }
    const expectation: AuditPackExpectation | undefined =
      expected === undefined
        ? undefined
        : 'summary' in expected
          ? expected.summary
          : expected;
    const receipts = pack.receipts;
    const problems: ReceiptProblem[] = [];
    const verdicts: ReceiptVerdict[] = [];
    // 2026-11-08 审计 P1（空包真空合格）：`[].every(...)` 恒 true，旧实现因此把
    // `{receipts: []}` 判成 ok:true——「空真」被读成「完好」。空包没有任何可复核对象，
    // 必须机读为 EMPTY_PACK 的失败。
    if (receipts.length === 0) {
      problems.push({
        code: 'EMPTY_PACK',
        seq: 0,
        detail: `审计包 receipts 为空：没有任何可复核回执，空真值不得判 ok（拒绝空包充当「完好」）`,
      });
    }
    let previousHash = ReceiptChain.GENESIS;
    let tailHash = ReceiptChain.GENESIS;
    for (let i = 0; i < receipts.length; i++) {
      const receipt = receipts[i];
      if (!AuditPackVerifier.isReceiptShape(receipt)) {
        problems.push({
          code: 'MALFORMED_PACK',
          seq: i + 1,
          detail: `第 ${String(i + 1)} 条回执形状非法（payload/anchors/signature 缺失或类型不符）`,
        });
        continue;
      }
      const { verdict, problems: one } = this.verifyOne(receipt, {
        previousHash,
        expectedSeq: i + 1,
        trustStore,
        anchorTrust,
        expectedIssuerId: pack.issuerId,
      });
      verdicts.push(verdict);
      problems.push(...one);
      // 载荷不可规范化时 verifyOne 已记 NOT_CANONICAL；保持 previousHash 不动，
      // 让后续条目必然 chain-break，而不是抛裸异常中断整包复核。
      if (AuditPackVerifier.canonicalOf(receipt.payload) !== undefined) {
        tailHash = ReceiptChain.hashOf(receipt.payload);
        previousHash = tailHash;
      }
    }
    // 带外可信摘要：线性链自身无法检出尾条被改/被删（尾条没有下一条来绑定它）。
    if (expectation !== undefined) {
      if (expectation.issuerId !== undefined && pack.issuerId !== expectation.issuerId) {
        problems.push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: `issuer 不符：期望 ${String(expectation.issuerId)}，实际 ${String(pack.issuerId)}`,
        });
      }
      if (receipts.length !== expectation.receiptCount) {
        problems.push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: `回执条数不符：期望 ${String(expectation.receiptCount)}，实际 ${String(receipts.length)}（尾截断/追加）`,
        });
      }
      if (!HashChain.equal(tailHash, expectation.tailHash)) {
        problems.push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: `尾条 payloadHash 不符：期望 ${String(expectation.tailHash.slice(0, 12))}…，实际 ${String(tailHash.slice(0, 12))}…（尾条被改）`,
        });
      }
    }
    let commitment: { readonly checked: boolean; readonly valid: boolean } | undefined;
    if (expected !== undefined && 'summary' in expected) {
      commitment = AuditPackVerifier.verifySummarySignature(expected, trustStore, (problem) => problems.push(problem));
    }
    const chainOkAll = verdicts.every((v) => v.chainOk);
    // `anchored` 只认 Rfc3161Verifier 的 verified 结论（imprint + CMS 签名都过）；
    // 没有 TSA 信任输入 / 令牌畸形 / 签名不符都令其为 false。
    const anchoredAll = receipts.length > 0 && verdicts.length === receipts.length && verdicts.every((v) => v.anchored);
    const signedAll = verdicts.length > 0 && verdicts.every((v) => v.signatureChecked && v.signatureValid === true);
    // 问题分两层：结构类（链/哈希/验签/形状）决定 ok；合规档类（锚定/来源未证明）只压 compliant——
    // 一条「链完整但没锚定」的包是**真包**（ok），只是不满足合规档。
    const structural = problems.filter(
      (p) => !AuditPackVerifier.ANCHOR_PROBLEM_CODES.has(p.code) && p.code !== 'UNPROVEN_ORIGIN',
    );
    // ANCHOR_VERIFIED 是正面的机读记录，不是「待修问题」——不参与 compliant 的阻塞判断。
    const blocking = problems.filter((p) => p.code !== 'ANCHOR_VERIFIED');
    return {
      ok: structural.length === 0 && chainOkAll,
      receiptCount: receipts.length,
      compliant: blocking.length === 0 && chainOkAll && anchoredAll && signedAll,
      signatureChecked: verdicts.length > 0 && verdicts.every((v) => v.signatureChecked),
      commitmentChecked: commitment?.checked === true && commitment.valid,
      problems,
      verdicts,
    };
  }

  /**
   * 流式复核一个回执存档文件（启动接管用，内存不随链长增长）。
   *
   * 与 {@link verify} 共用同一份 `verifyOne` / 规范化 / 摘要验签实现；差别只是
   * 逐行读取并且**不保留逐条 verdict**（启动只需要 ok/问题码/条数/尾哈希）。
   * @param path 回执 JSONL 路径。
   * @param issuerId 期望 issuer（与包级承诺同口径）。
   * @param trustStore 可选信任根。
   * @param expected 可选带外承诺。
   * @param anchorTrust 可选 TSA 信任输入。
   * @returns 流式复核结论（问题列表最多 500 条，超出置 truncated）。
   */
  public verifyFile(
    path: string,
    issuerId: string,
    trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary,
    anchorTrust?: Rfc3161TrustInput,
  ): AuditArchiveVerdict {
    const MAX_PROBLEMS = 500;
    // R4/p04-3：与 `verify` 同一道形状守卫（畸形 expected 不得在这里裸解引用）。
    if (expected !== undefined && !AuditPackVerifier.isExpectationMaterial(expected)) {
      return {
        ok: false,
        receiptCount: 0,
        tailHash: ReceiptChain.GENESIS,
        problems: [
          {
            code: 'MALFORMED_PACK',
            seq: 0,
            detail: `expected 形状非法：须为 {receiptCount,tailHash,issuerId?} 或 {summary,signature}（拒绝裸解引用）`,
          },
        ],
        problemsTruncated: false,
      };
    }
    const expectation: AuditPackExpectation | undefined =
      expected === undefined ? undefined : 'summary' in expected ? expected.summary : expected;
    const problems: ReceiptProblem[] = [];
    let truncated = false;
    const push = (problem: ReceiptProblem): void => {
      if (problems.length < MAX_PROBLEMS) problems.push(problem);
      else truncated = true;
    };
    if (!this.reader.exists(path)) {
      return {
        ok: false,
        receiptCount: 0,
        tailHash: ReceiptChain.GENESIS,
        problems: [{ code: 'EMPTY_PACK', seq: 0, detail: `审计包 receipts 为空：没有任何可复核回执，空真值不得判 ok（拒绝空包充当「完好」）` }],
        problemsTruncated: false,
      };
    }
    let previousHash = ReceiptChain.GENESIS;
    let tailHash = ReceiptChain.GENESIS;
    let count = 0;
    let chainOkAll = true;
    let anchoredAll = true;
    let verdictCount = 0;
    try {
      this.reader.forEachLine(path, (raw) => {
        if (raw.trim() === '') return;
        // 2026-12-12 CR2 H3：撕裂行墓碑不是业务回执——repair 写墓碑后，若不跳过，
        // 本函数会把它判 MALFORMED_PACK 并让后续每条回执 SEQ_GAP，启动永久失败。
        if (DurableJsonlAppender.isTombstone(raw)) return;
        count += 1;
        let receipt: unknown;
        try {
          receipt = JSON.parse(raw);
        } catch {
          chainOkAll = false;
          push({
            code: 'MALFORMED_PACK',
            seq: count,
            detail: `第 ${String(count)} 条回执形状非法（payload/anchors/signature 缺失或类型不符）`,
          });
          return;
        }
        if (!AuditPackVerifier.isReceiptShape(receipt)) {
          chainOkAll = false;
          push({
            code: 'MALFORMED_PACK',
            seq: count,
            detail: `第 ${String(count)} 条回执形状非法（payload/anchors/signature 缺失或类型不符）`,
          });
          return;
        }
        const one = this.verifyOne(receipt, {
          previousHash,
          expectedSeq: count,
          trustStore,
          anchorTrust,
          expectedIssuerId: issuerId,
        });
        one.problems.forEach(push);
        verdictCount += 1;
        chainOkAll = chainOkAll && one.verdict.chainOk;
        anchoredAll = anchoredAll && one.verdict.anchored;
        if (AuditPackVerifier.canonicalOf(receipt.payload) !== undefined) {
          tailHash = ReceiptChain.hashOf(receipt.payload);
          previousHash = tailHash;
        }
      });
    } catch (error) {
      chainOkAll = false;
      push({
        code: 'MALFORMED_PACK',
        seq: count + 1,
        detail: `第 ${String(count + 1)} 条回执形状非法（payload/anchors/signature 缺失或类型不符）` + ' ' + ErrorMessage.of(error),
      });
    }
    if (count === 0) {
      push({ code: 'EMPTY_PACK', seq: 0, detail: `审计包 receipts 为空：没有任何可复核回执，空真值不得判 ok（拒绝空包充当「完好」）` });
    }
    if (expectation !== undefined) {
      if (expectation.issuerId !== undefined && issuerId !== expectation.issuerId) {
        push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: `issuer 不符：期望 ${String(expectation.issuerId)}，实际 ${issuerId}`,
        });
      }
      if (count !== expectation.receiptCount) {
        push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: `回执条数不符：期望 ${String(expectation.receiptCount)}，实际 ${String(count)}（尾截断/追加）`,
        });
      }
      if (!HashChain.equal(tailHash, expectation.tailHash)) {
        push({
          code: 'EXPECTED_MISMATCH',
          seq: 0,
          detail: `尾条 payloadHash 不符：期望 ${String(expectation.tailHash.slice(0, 12))}…，实际 ${String(tailHash.slice(0, 12))}…（尾条被改）`,
        });
      }
    }
    if (expected !== undefined && 'summary' in expected) {
      AuditPackVerifier.verifySummarySignature(expected, trustStore, (problem) => push(problem));
    }
    const structural = problems.filter(
      (problem) => !AuditPackVerifier.ANCHOR_PROBLEM_CODES.has(problem.code) && problem.code !== 'UNPROVEN_ORIGIN',
    );
    // anchoredAll 只影响 compliant；启动只关心 ok（结构 + 链 + 验签）。
    void anchoredAll;
    void verdictCount;
    return {
      ok: structural.length === 0 && chainOkAll,
      receiptCount: count,
      tailHash,
      problems,
      problemsTruncated: truncated,
    };
  }
}
