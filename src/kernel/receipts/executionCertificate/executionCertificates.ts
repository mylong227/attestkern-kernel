import { createHash } from "node:crypto";
import { HashChain } from "../../util/api/chain.ts";
import type { ReceiptSignature } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { ExecutionCertificate, ExecutionCertificateProblem, ExecutionCertificateVerdict, MerkleInclusionProof } from '../../../contracts/ports/receipts/executionCertificate.ts';
import type { SignedExecutionCertificate } from '../../../contracts/ports/receipts/executionCertificate/signedExecutionCertificate.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import { CanonicalOrder } from "../../../foundation/canonicalOrder.ts";
import { Ed25519PublicKey } from "../../../foundation/ed25519PublicKey.ts";
import { ErrorMessage } from "../../../foundation/errorMessage.ts";
import { Shape } from '../../../foundation/shape/shape.ts';
import type { TrustStore } from '../auditPack/trustStore.ts';
import { EnvelopeSignature } from "../envelopeSignature.ts";
import { EventMerkle } from "../eventMerkle.ts";
import type { BuildExecutionCertificateOptions } from "../executionCertificate/buildExecutionCertificateOptions.ts";
import type { VerifyExecutionCertificateOptions } from "../executionCertificate/verifyExecutionCertificateOptions.ts";
import { Jcs } from "../../../foundation/jcs.ts";
import type { ReceiptSigner } from "../receiptChain.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 执行证书领域类（纯静态：构造/签名/复核/单事件溯源的唯一实现）。 */
export class ExecutionCertificates {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /** 证书形状（schema 即类型表；披露包复核复用同一份，避免字段语义两处手写漂移）。 */
  private static readonly certificateShape = Shape.objectOf({
    version: Shape.literal(1),
    sessionId: Shape.isString,
    eventCount: Shape.isNonNegativeInt,
    eventRoot: Shape.matching(/^[0-9a-f]{64}$/u),
    issuedAt: Shape.isString,
    receipt: Shape.optional(Shape.objectOf({
      issuerId: Shape.isString,
      receiptCount: Shape.isNonNegativeInt,
      tailHash: Shape.matching(/^[0-9a-f]{64}$/u),
      merkleRoot: Shape.optional(Shape.matching(/^[0-9a-f]{64}$/u)),
    })),
  });

  /** 签名块形状（`ReceiptSignature`：alg/kid/value 必填，version 可选）。 */
  private static readonly signatureShape = Shape.objectOf({
    alg: Shape.literal('EdDSA', 'ES256'),
    kid: Shape.isString,
    value: Shape.isString,
    version: Shape.optional(Shape.literal(1, 2)),
  });

  /** 证书形状守卫。 */
  public static isShape(value: unknown): value is ExecutionCertificate {
    return ExecutionCertificates.certificateShape(value);
  }

  /** 签名块形状守卫（R4/p04-3：公开 verify 不得对畸形信封裸解引用）。 */
  private static isSignatureShape(value: unknown): boolean {
    return ExecutionCertificates.signatureShape(value);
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
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, `执行证书要求事件流同属一个会话（发现跨会话事件）`);
    }
    const sessionId = options.sessionId ?? firstSession;
    if (sessionId === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `空事件流构造执行证书必须显式给 sessionId`);
    }
    // 2026-11-11 审计 P3：显式 sessionId 覆盖不得与事件流不一致——构造侧与 verify
    // 侧（跨会话检出）同口径 fail-fast，不让坏证书流到签名之后才被发现。
    if (firstSession !== undefined && firstSession !== sessionId) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, `执行证书要求事件流同属一个会话（发现跨会话事件）`);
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
        signatureChecked: false,
        problems: [{ code: 'MALFORMED_CERTIFICATE', detail: `证书形状非法（version/count/root 缺失）` }],
      };
    }
    // R4/p04-3：信封里的 `signature` 可能为 null/缺 kid——旧实现直接读 `signature.kid` 抛
    // 裸 TypeError（公开复核器必须回机读码）。
    if ('signature' in signed && !ExecutionCertificates.isSignatureShape(signed.signature)) {
      return {
        ok: false,
        signatureChecked: false,
        problems: [
          { code: 'MALFORMED_CERTIFICATE', detail: `证书签名块形状非法（alg/kid/value 缺失或类型不符）` },
        ],
      };
    }
    if (events.some((event) => event.sessionId !== certificate.sessionId)) {
      problems.push({
        code: 'SESSION_MISMATCH',
        detail: `事件流含非 ${String(certificate.sessionId)} 会话的事件`,
      });
    }
    if (events.length !== certificate.eventCount) {
      problems.push({
        code: 'EVENT_COUNT_MISMATCH',
        detail: `事件条数不符：证书 ${String(certificate.eventCount)}，实际 ${String(events.length)}`,
      });
    }
    const { root } = EventMerkle.build(events);
    if (!HashChain.equal(root, certificate.eventRoot)) {
      problems.push({
        code: 'EVENT_ROOT_MISMATCH',
        detail: `Merkle 根不符：证书 ${String(certificate.eventRoot.slice(0, 12))}…，实际 ${String(root.slice(0, 12))}…（篡改/删改/换序）`,
      });
    }
    if (options.receipt !== undefined && certificate.receipt === undefined) {
      // 2026-12-12 CR2 M12：调用方给出带外承诺，而证书侧绑定被删——期望不得被静默忽略。
      problems.push({
        code: 'RECEIPT_BINDING_MISMATCH',
        detail: '调用方给出回执绑定期望，但证书未绑定任何回执链（绑定字段被删或从未写入）',
      });
    }
    if (certificate.receipt !== undefined && options.receipt !== undefined) {
      const expected = options.receipt;
      const actual = certificate.receipt;
      if (
        actual.issuerId !== expected.issuerId ||
        actual.receiptCount !== expected.receiptCount ||
        !HashChain.equal(actual.tailHash, expected.tailHash) ||
        (expected.merkleRoot !== undefined &&
          (actual.merkleRoot === undefined || !HashChain.equal(actual.merkleRoot, expected.merkleRoot)))
      ) {
        problems.push({
          code: 'RECEIPT_BINDING_MISMATCH',
          detail: `证书绑定的回执链尾与调用方期望不一致（事件流与回执链不是同一次运行）`,
        });
      }
    }
    let signatureChecked = false;
    if ('signature' in signed) {
      // 「检查过」只认「有签名且信任根含该 kid」：未签名/无信任根时 ok 只代表结构自洽。
      // 形状已在入口守卫过，这里用的是收窄后的合法签名块。
      signatureChecked = options.trustStore?.[signed.signature.kid] !== undefined;
      ExecutionCertificates.verifyCertificateSignature(certificate, signed.signature, options.trustStore, problems);
    }
    return { ok: problems.length === 0, signatureChecked, problems };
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
      !HashChain.equal(proof.root, certificate.eventRoot) ||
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
    // 2026-12-12 CR2 M3：标签与实现必须一致（形状允许 ES256；此处只做 Ed25519）。
    if (signature.alg !== 'EdDSA') {
      problems.push({
        code: 'SIGNATURE_INVALID',
        detail: `证书签名算法标签非 EdDSA（${String(signature.alg)}）——算法标签不能形同虚设`,
      });
      return;
    }
    const keyMaterial = trustStore?.[signature.kid];
    if (keyMaterial === undefined) {
      problems.push({
        code: 'UNPROVEN_ORIGIN',
        detail: `证书签名存在但信任根没有 kid=${String(signature.kid)} 的公钥——来源未证明`,
      });
      return;
    }
    try {
      const valid = Ed25519PublicKey.verifyMaterial(
        EnvelopeSignature.signedBytesOf(certificate, signature),
        signature.value,
        typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
      );
      if (!valid) {
        problems.push({ code: 'SIGNATURE_INVALID', detail: `证书签名验证失败（证书被改或签名不匹配）` });
      }
      // 结构不可达：`Ed25519PublicKey.verifyMaterial` 内部已把「公钥非法 / 签名非 base64 /
      // 验签抛错」统一归一为 `false`，不会向调用方抛异常——这里只是防御性兜底。
      /* v8 ignore next 6 */
    } catch (error) {
      problems.push({
        code: 'SIGNATURE_INVALID',
        detail: `证书验签异常：${String(ErrorMessage.of(error))}`,
      });
    }
  }
}
