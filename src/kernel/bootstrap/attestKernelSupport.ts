import { createHash } from 'node:crypto';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type { SignedExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate/signedExecutionCertificate.ts';
import { ExecutionCertificates } from '../receipts/executionCertificate/executionCertificates.ts';
import type { ReceiptSigner } from '../receipts/receiptChain.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';

/** AttestKernel 装配与回执共用的纯工具（静态、无状态）。 */
export class AttestKernelSupport {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 事件 payload 收窄为普通对象（未知类型保持只读访问）。
   * @param value 任意 payload。
   * @returns 记录；非对象时为空对象。
   */
  public static asRecord(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  /**
   * 取非空字符串。
   * @param value 任意值。
   * @returns 字符串或 undefined。
   */
  public static stringOf(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
  }

  /**
   * 参数摘要：SHA-256(JSON)，与 receipts 文档的 `argsDigest` 口径一致。
   * @param value 工具参数。
   * @returns hex 摘要。
   */
  public static digestOf(value: unknown): string {
    let text: string;
    try {
      text = JSON.stringify(value ?? null);
    } catch {
      text = String(value);
    }
    return createHash('sha256').update(text, 'utf8').digest('hex');
  }

  /**
   * 用给定事件快照签发执行证书（不重读事件流）。
   * @param events 事件快照。
   * @param sessionId 会话 id。
   * @param signer 回执签名器（缺省即 fail-closed）。
   * @param receipts 回执链视图（绑定链尾；未启用回执时为 undefined）。
   * @param tools 当前工具面。
   * @returns 已签名证书。
   */
  public static async signCertificate(
    events: readonly SessionEvent[],
    sessionId: string,
    signer: ReceiptSigner | undefined,
    receipts: {
      readonly issuerId: string;
      readonly chain: { readonly length: () => number; readonly tailHash: () => string };
    } | undefined,
    tools: readonly ToolDefinition[],
    issuedAt?: string,
  ): Promise<SignedExecutionCertificate> {
    if (signer === undefined) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `AttestKernel: 执行证书需要回执签名器（receipts 开启且未设 sign:false）——未签名证书无法证明来源，故不产出`,
      );
    }
    const receiptBinding =
      receipts === undefined
        ? undefined
        : {
            issuerId: receipts.issuerId,
            receiptCount: receipts.chain.length(),
            tailHash: receipts.chain.tailHash(),
          };
    const certificate = ExecutionCertificates.build({
      events,
      sessionId,
      issuedAt,
      ...(receiptBinding === undefined ? {} : { receipt: receiptBinding }),
      tools,
    });
    return await ExecutionCertificates.sign(certificate, signer);
  }

  /**
   * 错误信息压成一行（日志/关闭告警用）。
   * @param error 捕获的异常。
   * @returns 可读消息。
   */
  public static messageOf(error: unknown): string {
    return ErrorMessage.of(error);
  }

  /**
   * 会话 id → 安全文件名片段（防路径分隔符/空白注入；空则 `session`）。
   * @param value 会话 id。
   * @returns 文件名片段。
   */
  public static safeFilePart(value: string): string {
    const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+/u, '');
    return cleaned === '' ? 'session' : cleaned;
  }

  /** 保留普通小写 ID 的兼容路径，其他 ID 使用独立的摘要命名空间。 */
  public static certificateName(id: string): string {
    const plain = /^[a-z0-9][a-z0-9_-]{0,127}$/u.test(id) && !/^(?:aux|con|prn|nul|com\d|lpt\d)$/u.test(id);
    return (plain ? id : '~' + createHash('sha256').update(id, 'utf16le').digest('hex')) + '.json';
  }

  /**
   * 稳定时间戳文件片段（ISO 时间去冒号/点）。
   * @param at 时刻（缺省当前时间）。
   * @returns 形如 `2026-11-08T04-00-00-000Z`。
   */
  public static stamp(at: Date = new Date()): string {
    return at.toISOString().replace(/[:.]/gu, '-');
  }
}
