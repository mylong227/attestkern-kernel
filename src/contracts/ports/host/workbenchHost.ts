import type { AuditPack, AuditPackVerdict } from '../receipts/auditPack.ts';
import type { HostFacade } from './hostFacade.ts';

/** 工作台宿主只提供监听、鉴权、日志和离线审计复核。 */
export interface WorkbenchHost extends Pick<HostFacade, 'auth' | 'env' | 'log' | 'ports'> {
  bracketedHost(host: string): string;
  verifyAudit(pack: AuditPack, trustStore?: Readonly<Record<string, string>>): AuditPackVerdict;
}
