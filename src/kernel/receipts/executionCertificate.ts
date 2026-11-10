/**
 * 执行证书（M14）：proof-carrying execution 的内核侧实现。
 *
 * ## 研究问题
 *
 * 现有回执链证明「每个动作被记录并被签发」，但离线收证方仍要问三个问题：
 *  1. 我拿到的事件流是否**完整**（有没有被删中间/尾部）？
 *  2. 顺序是否就是签发时的顺序？
 *  3. 某一条事件是否属于这次运行（不必拿到整份日志）？
 *
 * ## 构造
 *
 * - `eventRoot = Merkle(JCS-normalized events)`（叶子/内部域分离 + 奇数上提）；
 * - 证书绑定 `{sessionId, eventCount, eventRoot}`，可选绑定回执链
 *   `{issuerId, receiptCount, tailHash}` 与工具面摘要；
 * - 签发方用与回执相同的 signer 对 `JCS(certificate)` 签名（经 `EnvelopeSignature.sign`）；
 * - 收证方重算 Merkle 根/条数/会话，验签（有信任根时），并可用包含证明做单事件溯源。
 *
 * ## 安全边界（如实）
 *
 * - 哈希碰撞抵抗 ⇒ 改事件、删事件、换顺序都会改变根；
 * - 回执链尾绑定 ⇒ 事件流与「动作级签名链」互相咬合，不能只伪造一边；
 * - **不能**证明事件内容本身为真（那要靠审批/工具输出签名/外部锚定）；
 * - 没有 witness cosign / 时间戳时，签发方仍可整体重写一份自洽的新历史。
 *
 * @maturity L1 — 构造与篡改检出由契约/属性判据钉死；外部 witness 未实现
 * @maturityEvidence tests/contract/executionCertificate.test.ts
 */
import { ErrorMessage } from '../util/errorMessage.ts';
import { createHash } from 'node:crypto';

import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ReceiptSignature } from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  ExecutionCertificate,
  ExecutionCertificateProblem,
  ExecutionCertificateReceiptBinding,
  ExecutionCertificateVerdict,
  MerkleInclusionProof,
  SignedExecutionCertificate,
} from '../../contracts/ports/receipts/executionCertificate.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool.ts';
import type { TrustStore } from './auditPack.ts';
import { EventMerkle } from './eventMerkle.ts';
import { Jcs } from './jcs.ts';
import { Ed25519PublicKey } from '../util/ed25519PublicKey.ts';
import type { ReceiptSigner } from './receiptChain.ts';
import { EnvelopeSignature } from './envelopeSignature.ts';
import { Shape } from '../util/shapeGuard.ts';
import { CanonicalOrder } from '../util/canonicalOrder.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 构造选项。 */
export interface BuildExecutionCertificateOptions {
  /** 完整事件流（同一会话）。 */
  readonly events: readonly SessionEvent[];
  /** 回执链尾摘要（可选；启用回执时传入）。 */
  readonly receipt?: ExecutionCertificateReceiptBinding | undefined;
  /** 本次暴露的工具定义（可选；只对 name/description/parameters 做 JCS 摘要）。 */
  readonly tools?: readonly ToolDefinition[] | undefined;
  /** 签发时刻（缺省当前时间；测试可注入）。 */
  readonly issuedAt?: string | undefined;
  /** 会话 id 覆盖（缺省取首条事件；空事件流必须显式给）。 */
  readonly sessionId?: string | undefined;
}

/** 复核选项。 */
export interface VerifyExecutionCertificateOptions {
  /** 信任根（kid → 公钥）；给出时签名摘要会真正验签。 */
  readonly trustStore?: TrustStore | undefined;
  /** 期望的回执绑定（可由 `ReceiptChain.summary()` 得到）；给出时比对。 */
  readonly receipt?: ExecutionCertificateReceiptBinding | undefined;
}

/** 执行证书领域类（纯静态：构造/签名/复核/单事件溯源的唯一实现）。 */
export class ExecutionCertificates {
  private constructor() {}

  /** 证书形状（schema 即类型表；披露包复核复用同一份，避免字段语义两处手写漂移）。 */
  private static readonly certificateShape = Shape.objectOf({
    version: Shape.literal(1),
    sessionId: Shape.isString,
    eventCount: Shape.isNonNegativeInt,
    eventRoot: Shape.matching(/^[0-9a-f]{64}$/u),
    issuedAt: Shape.isString,
  });

  /** 证书形状守卫。 */
  public static isShape(value: unknown): value is ExecutionCertificate {
    return ExecutionCertificates.certificateShape(value);
  }

  /** SHA-256 hex（本地小工具，避免把 crypto 细节散落各文件）。 */
  private static createHashHex(text: string): string {
    return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
  }

  /** 工具面摘要：按工具名排序后对定义做 JCS 摘要。
   * 排序用代码单元序（不用 `localeCompare`）：签名载荷必须与环境 locale 无关，
   * 否则「自己签的证书换个环境验不过」（2026-11-07 审计 P1）。
   */
  public static digestOf(tools: readonly ToolDefinition[]): string {
    const normalized = [...tools]
      .sort((a, b) => CanonicalOrder.compare(a.name, b.name))
      .map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        parameters: tool.parameters,
      }));
    return ExecutionCertificates.createHashHex(Jcs.serialize(normalized));
  }

  /**
   * 构造执行证书。
   * @param options 事件流、回执绑定、工具面与时间。
   * @returns 未签名证书。
   * @throws Error 事件流跨会话 / 空流未给 sessionId。
   */
  public static build(options: BuildExecutionCertificateOptions): ExecutionCertificate {
    const { events } = options;
    const firstSession = events[0]?.sessionId;
    if (firstSession !== undefined && events.some((event) => event.sessionId !== firstSession)) {
      throw new Error(KernelTexts.get('executionCertificate.build.error.1'));
    }
    const sessionId = options.sessionId ?? firstSession;
    if (sessionId === undefined) {
      throw new Error(KernelTexts.get('executionCertificate.build.error.2'));
    }
    // 2026-11-11 审计 P3：显式 sessionId 覆盖不得与事件流不一致——构造侧与 verify
    // 侧（跨会话检出）同口径 fail-fast，不让坏证书流到签名之后才被发现。
    if (firstSession !== undefined && firstSession !== sessionId) {
      throw new Error(KernelTexts.get('executionCertificate.build.error.1'));
    }
    const { root } = EventMerkle.build(events);
    return {
      version: 1,
      sessionId,
      eventCount: events.length,
      eventRoot: root,
      ...(options.receipt !== undefined ? { receipt: options.receipt } : {}),
      ...(options.tools !== undefined ? { toolSurfaceDigest: ExecutionCertificates.digestOf(options.tools) } : {}),
      issuedAt: options.issuedAt ?? new Date().toISOString(),
    };
  }

  /**
   * 签名执行证书（对 `JCS(certificate)` 裸字节签名，与回执同一口径）。
   * @param certificate 证书。
   * @param signer 签名器（与回执链可共用）。
   * @returns 已签名证书。
   */
  public static async sign(
    certificate: ExecutionCertificate,
    signer: ReceiptSigner,
  ): Promise<SignedExecutionCertificate> {
    return { certificate, signature: await EnvelopeSignature.sign(certificate, signer) };
  }

  /**
   * 离线复核执行证书：事件流完整/顺序/会话 + 回执绑定 + 签名。
   * @param events 待复核事件流。
   * @param signed 已签名或未签名证书。
   * @param options 信任根与期望回执绑定。
   * @returns 复核结论（ok=false 时 problems 可读）。
   */
  public static verify(
    events: readonly SessionEvent[],
    signed: SignedExecutionCertificate | ExecutionCertificate,
    options: VerifyExecutionCertificateOptions = {},
  ): ExecutionCertificateVerdict {
    const problems: ExecutionCertificateProblem[] = [];
    const certificate = 'certificate' in signed ? signed.certificate : signed;
    if (!ExecutionCertificates.isShape(certificate)) {
      return {
        ok: false,
        problems: [{ code: 'MALFORMED_CERTIFICATE', detail: KernelTexts.get('executionCertificate.verify.detail.1') }],
      };
    }
    if (events.some((event) => event.sessionId !== certificate.sessionId)) {
      problems.push({
        code: 'SESSION_MISMATCH',
        detail: KernelTexts.get('executionCertificate.verify.detail.2', { arg0: String(certificate.sessionId) }),
      });
    }
    if (events.length !== certificate.eventCount) {
      problems.push({
        code: 'EVENT_COUNT_MISMATCH',
        detail: KernelTexts.get('executionCertificate.verify.detail.3', { arg0: String(certificate.eventCount), arg1: String(events.length) }),
      });
    }
    const { root } = EventMerkle.build(events);
    if (root !== certificate.eventRoot) {
      problems.push({
        code: 'EVENT_ROOT_MISMATCH',
        detail: KernelTexts.get('executionCertificate.verify.detail.4', { arg0: String(certificate.eventRoot.slice(0, 12)), arg1: String(root.slice(0, 12)) }),
      });
    }
    if (certificate.receipt !== undefined && options.receipt !== undefined) {
      const expected = options.receipt;
      const actual = certificate.receipt;
      if (
        actual.issuerId !== expected.issuerId ||
        actual.receiptCount !== expected.receiptCount ||
        actual.tailHash !== expected.tailHash
      ) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: KernelTexts.get('executionCertificate.verify.detail.5'),
        });
      }
    }
    if ('signature' in signed) {
      ExecutionCertificates.verifyCertificateSignature(certificate, signed.signature, options.trustStore, problems);
    }
    return { ok: problems.length === 0, problems };
  }

  /**
   * 校验单条事件是否属于证书（包含证明，无需整份事件流）。
   * @param certificate 证书。
   * @param event 单条事件。
   * @param proof 包含证明（由 `EventMerkle.proveEvent` 生成）。
   * @returns 是否属于该证书。
   */
  public static verifyEventInclusion(
    certificate: ExecutionCertificate,
    event: SessionEvent,
    proof: MerkleInclusionProof,
  ): boolean {
    if (
      proof.root !== certificate.eventRoot ||
      proof.eventCount !== certificate.eventCount ||
      event.sessionId !== certificate.sessionId
    ) {
      return false;
    }
    const leaf = EventMerkle.leafHash(event);
    return EventMerkle.verifyInclusion(leaf, proof);
  }

  /** 验签（缺信任根 ⇒ 如实标未证明，不谎报已查）。 */
  private static verifyCertificateSignature(
    certificate: ExecutionCertificate,
    signature: ReceiptSignature,
    trustStore: TrustStore | undefined,
    problems: ExecutionCertificateProblem[],
  ): void {
    const keyMaterial = trustStore?.[signature.kid];
    if (keyMaterial === undefined) {
      problems.push({
        code: 'UNPROVEN_ORIGIN',
        detail: KernelTexts.get('executionCertificate.verifyCertificateSignature.detail.1', { arg0: String(signature.kid) }),
      });
      return;
    }
    try {
      const valid = Ed25519PublicKey.verifyMaterial(
        Jcs.serialize(certificate),
        signature.value,
        typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
      );
      if (!valid) {
        problems.push({ code: 'SIGNATURE_INVALID', detail: KernelTexts.get('executionCertificate.verifyCertificateSignature.detail.2') });
      }
    } catch (error) {
      problems.push({
        code: 'SIGNATURE_INVALID',
        detail: KernelTexts.get('executionCertificate.verifyCertificateSignature.detail.3', { arg0: String(ErrorMessage.of(error)) }),
      });
    }
  }
}
