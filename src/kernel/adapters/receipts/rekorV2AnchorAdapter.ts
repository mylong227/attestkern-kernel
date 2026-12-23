import type { EvidenceAnchorReceipt } from '../../../contracts/ports/receipts/evidenceAnchorReceipt.ts';
import type { TransparencyAnchorPort } from '../../../contracts/ports/receipts/transparencyAnchorPort.ts';
import type { RekorV2AnchorOptions } from '../../../contracts/ports/receipts/rekorV2AnchorOptions.ts';
import type { RekorV2Transport } from '../../../contracts/ports/receipts/rekorV2Transport.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/**
 * Rekor v2 / SCITT 批量透明锚适配器（P0-A）。
 *
 * 批量提交 payload 摘要，返回由远端透明日志签发的 inclusion/checkpoint 证明；
 * 远端失败一律返回空数组，由 `EvidenceAnchoring` 如实标记未锚定，绝不阻断主流程。
 * 端点、信任根与传输全部由宿主注入——内核不硬编码 URL、不持有日志公钥。
 */
export class RekorV2AnchorAdapter implements TransparencyAnchorPort {
  private static readonly HASH = /^[a-f0-9]{64}$/u;
  private static readonly RECEIPT = Shape.objectOf({
    payloadHash: Shape.matching(/^[a-f0-9]{64}$/u),
    anchors: Shape.nonEmptyArrayOf(Shape.objectOf({
      kind: Shape.literal('rekor'),
      value: Shape.matching(/\S/u),
      anchoredAt: Shape.matching(/\S/u),
    })),
  });
  private static readonly RESPONSE = Shape.objectOf({
    receipts: Shape.arrayOf(RekorV2AnchorAdapter.RECEIPT),
  });

  private readonly endpoint: string;
  private readonly transport: RekorV2Transport;

  /** @param options 端点与传输端口；缺省传输使用全局 fetch。 */
  public constructor(options: RekorV2AnchorOptions) {
    this.endpoint = options.endpoint;
    this.transport = options.transport ?? RekorV2AnchorAdapter.globalTransport();
  }

  /** 批量锚定摘要；任何远端/形状失败均 fail-closed 返回空数组。 */
  public async anchor(payloadHashes: readonly string[]): Promise<readonly EvidenceAnchorReceipt[]> {
    if (!Array.isArray(payloadHashes) ||
        !payloadHashes.every((hash) => RekorV2AnchorAdapter.HASH.test(hash))) return [];
    try {
      const response = await this.transport.post(this.endpoint, {
        entries: payloadHashes.map((hash) => ({ kind: 'hashedrekord', hash })),
      });
      if (!response.ok || response.status < 200 || response.status >= 300) return [];
      const raw: unknown = await response.json();
      if (!Shape.isObject(raw) || !RekorV2AnchorAdapter.RESPONSE(raw)) return [];
      return raw.receipts.filter((receipt) => payloadHashes.includes(receipt.payloadHash));
    } catch {
      return [];
    }
  }

  /** 全局 fetch 适配到注入端口（仅在宿主未注入时使用）。 */
  private static globalTransport(): RekorV2Transport {
    return {
      post: async (url, body) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        return {
          ok: response.ok,
          status: response.status,
          json: async () => response.json(),
        };
      },
    };
  }
}
