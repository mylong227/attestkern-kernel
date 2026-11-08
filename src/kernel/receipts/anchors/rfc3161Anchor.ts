/**
 * RFC 3161 时间戳锚定（TSA 客户端，可注入 fetch；无网/失败如实返回空）。
 *
 * 请求构造：最小 TimeStampReq（DER，手写编码）——version 1 + SHA-256 messageImprint
 * + certReq true。响应按 `application/timestamp-reply` 取原始令牌字节存档。
 *
 * 这里的「令牌字节包含 payloadHash」只是**请求期形态守卫**（拒绝明显错配的 TSA 响应），
 * 不构成验证；离线复核由 {@link Rfc3161Verifier} 真实解析 TSTInfo.messageImprint 并
 * （调用方给 TSA 信任输入时）验证 CMS 签名——见 docs/RECEIPTS.md §1.7。
 *
 * fail-soft 且**不静默**：网络错误记入 warn 日志、返回空数组——回执照常落账，
 * `anchors: []` 由复核判 `anchored:false`（绝不为凑数伪造锚）。
 */
import { ErrorMessage } from '../../util/errorMessage.ts';
import { randomBytes } from 'node:crypto';
import type { AnchorPort } from '../../../contracts/ports/receipts/anchorPort.ts';
import type { ReceiptAnchor } from '../../../contracts/ports/receipts/actionReceipt.ts';
import { log } from '../../util/logger.ts';

/** RFC 3161 锚定选项。 */
export interface Rfc3161AnchorOptions {
  /** TSA 端点 URL（如内部 TSA）。未配置 ⇒ 锚定器恒返回空（如实）。 */
  readonly tsaUrl?: string | undefined;
  /** fetch 注入缝（测试注入假 TSA；缺省全局 fetch）。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 请求超时毫秒（缺省 10_000）。 */
  readonly timeoutMs?: number | undefined;
}

/** RFC 3161 TSA 锚定器（实例 = 绑定一个 TSA 端点；静态 = 最小 DER/TSQ 编码）。 */
export class Rfc3161Anchor implements AnchorPort {
  // ---- 最小 DER 编码（只覆盖 TSQ 需要的形态） ----

  /** DER OID（sha256 = 2.16.840.1.101.3.4.2.1）。 */
  private static readonly SHA256_OID = Buffer.from([0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);

  /** DER 长度头。 */
  private static derLength(len: number): Buffer {
    if (len < 0x80) return Buffer.from([len]);
    const bytes: number[] = [];
    let v = len;
    while (v > 0) {
      bytes.unshift(v & 0xff);
      v >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  }

  /** DER TLV。 */
  private static tlv(tag: number, content: Buffer): Buffer {
    return Buffer.concat([Buffer.from([tag]), Rfc3161Anchor.derLength(content.length), content]);
  }

  /** 构造最小 TimeStampReq（certReq=true）。 */
  public static timeStampRequest(payloadHashHex: string): Buffer {
    const hash = Buffer.from(payloadHashHex, 'hex');
    const algoId = Rfc3161Anchor.tlv(0x30, Rfc3161Anchor.SHA256_OID); // SEQUENCE { OID }（无参数）
    const imprint = Rfc3161Anchor.tlv(0x30, Buffer.concat([algoId, Rfc3161Anchor.tlv(0x04, hash)]));
    const version = Rfc3161Anchor.tlv(0x02, Buffer.from([0x01])); // INTEGER 1
    const certReq = Rfc3161Anchor.tlv(0x01, Buffer.from([0xff])); // BOOLEAN TRUE
    const nonce = Rfc3161Anchor.tlv(0x02, Buffer.from(randomBytes(8)));
    return Rfc3161Anchor.tlv(0x30, Buffer.concat([version, imprint, nonce, certReq]));
  }

  private readonly fetchImpl: typeof fetch;

  public constructor(private readonly options: Rfc3161AnchorOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** {@inheritdoc AnchorPort.anchor} */
  public async anchor(payloadHash: string): Promise<readonly ReceiptAnchor[]> {
    const url = this.options.tsaUrl;
    if (url === undefined || url.trim() === '') {
      return []; // 未配置 TSA：如实无锚（调用方口径见模块头）
    }
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/timestamp-query' },
        body: new Uint8Array(Rfc3161Anchor.timeStampRequest(payloadHash)),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      });
      if (!response.ok) {
        log.warn('receipts.anchor.tsa_http_error', { status: response.status });
        return [];
      }
      const token = Buffer.from(await response.arrayBuffer());
      // 形态守卫：令牌必须内嵌**同一**载荷哈希（防错配的 TSA 响应混入链）。
      if (!token.includes(Buffer.from(payloadHash, 'hex'))) {
        log.warn('receipts.anchor.tsa_hash_mismatch', {});
        return [];
      }
      return [
        {
          kind: 'rfc3161',
          anchoredAt: new Date().toISOString(),
          token: token.toString('base64'),
        },
      ];
    } catch (error) {
      log.warn('receipts.anchor.tsa_unreachable', {
        error: ErrorMessage.of(error),
      });
      return [];
    }
  }
}
