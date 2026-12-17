
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { EvidenceSignerPort } from '../../../contracts/ports/receipts/evidenceSignerPort.ts';
import type { TransparencyAnchorPort } from '../../../contracts/ports/receipts/transparencyAnchorPort.ts';

/** exportAuditBundle 的导出选项（M58）。 */
export interface AuditBundleExportOptions {
  /** 生成自包含 HTML 时间线（timeline.html；默认不生成——审计包体积敏感时保持关闭）。 */
  readonly timeline?: boolean | undefined;
  /** 可选标准 in-toto/DSSE 证据信封；签名与锚验证器由复核方带外注入。 */
  readonly evidence?: EvidenceEnvelope | undefined;
  /** 边界外证据签名器：未显式给出 `evidence` 时自动从审计包核心摘要构造证据信封。 */
  readonly evidenceSigner?: EvidenceSignerPort | undefined;
  /** 可选透明日志批量锚端口；失败不阻断导出，但未锚定摘要会被显式保留。 */
  readonly transparencyAnchor?: TransparencyAnchorPort | undefined;
}
