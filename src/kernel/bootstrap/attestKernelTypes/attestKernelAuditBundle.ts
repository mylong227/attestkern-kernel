import type { SignedAuditBundle } from '../../../contracts/ports/receipts/auditBundle/signedAuditBundle.ts';

/** 单文件审计包导出结果（M16：事件 + 证书 + 回执 + 整包签名）。 */
export interface AttestKernelAuditBundle {
  readonly directory: string;
  /** 裸包路径（M20 交付编码未启用时写入；交付模式省略）。 */
  readonly bundlePath?: string;
  /** M20 交付模式：交付清单与分片路径。 */
  readonly manifestPath?: string;
  readonly partPaths?: readonly string[];
  /** M20 交付模式：实际使用的编码形态。 */
  readonly delivery?: {
    readonly gzip: boolean;
    readonly encrypted: boolean;
    readonly shards: number;
  };
  readonly trustPath: string;
  /** 审计包摘要（JCS SHA-256；可放公告/锚定）。 */
  readonly digestPath: string;
  readonly digest: string;
  /** 已签名包（`verifyAuditBundle(signed, {trustStore})` 可直接复核）。 */
  readonly signed: SignedAuditBundle;
  /** 自包含 HTML 时间线（M58，可选）：`options.timeline === true` 时生成（与机器 JSON 同源）。 */
  readonly timelineHtml?: string | undefined;
  /** 时间线落盘路径（`timeline.html`；timelineHtml 在位时同时写盘）。 */
  readonly timelinePath?: string | undefined;
}
