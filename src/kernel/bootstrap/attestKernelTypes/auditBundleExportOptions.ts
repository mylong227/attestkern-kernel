
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';

/** exportAuditBundle 的导出选项（M58）。 */
export interface AuditBundleExportOptions {
  /** 生成自包含 HTML 时间线（timeline.html；默认不生成——审计包体积敏感时保持关闭）。 */
  readonly timeline?: boolean | undefined;
  /** 可选标准 in-toto/DSSE 证据信封；签名与锚验证器由复核方带外注入。 */
  readonly evidence?: EvidenceEnvelope | undefined;
}
