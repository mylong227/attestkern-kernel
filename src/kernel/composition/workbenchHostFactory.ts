import type { WorkbenchHost } from '../../contracts/ports/host/workbenchHost.ts';
import { AuditPacks } from '../receipts/auditPack/auditPacks.ts';
import { ServerAuthGuard } from '../security/serverAuthGuard.ts';
import { DefaultHostFacade } from './defaultHostFacade.ts';

/** 独立 SDK 入口与内核内嵌工作台共用的宿主装配。 */
export class WorkbenchHostFactory {
  public create(): WorkbenchHost {
    const { auth, env, log, ports } = new DefaultHostFacade();
    return {
      auth, env, log, ports,
      bracketedHost: host => ServerAuthGuard.bracketedHost(host),
      verifyAudit: (pack, trust) => AuditPacks.verify(pack, trust),
    };
  }
}
