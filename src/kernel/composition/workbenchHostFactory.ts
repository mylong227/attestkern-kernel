import type { WorkbenchHost } from '../../contracts/ports/host/workbenchHost.ts';
import { AuditPacks } from '../receipts/auditPack/auditPacks.ts';
import { ServerAuthGuard } from '../security/serverAuthGuard.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import type { HostEnv } from '../../contracts/ports/host/hostEnv.ts';
import type { HostPorts } from '../../contracts/ports/host/hostPorts.ts';
import type { HostAuth } from '../../contracts/ports/host/hostAuth.ts';
import type { HostAuthGuard } from '../../contracts/ports/host/hostAuthGuard.ts';
import type { EnvName } from '../../contracts/ports/config/envName.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import type { IncomingMessage } from 'node:http';
import type { HostAuthRequest } from '../../contracts/ports/host/hostAuthRequest.ts';
import { log, Logger } from '../util/logger.ts';
import { KernelEnv } from '../config/kernelEnv.ts';
import { SafePort } from '../util/safePort.ts';

/** 日志能力：委托 kernel 日志基座单例。 */
const logger: HostLogger = {
  debug: (msg, fields) => log.debug(msg, fields),
  info: (msg, fields) => log.info(msg, fields),
  warn: (msg, fields) => log.warn(msg, fields),
  error: (msg, fields) => log.error(msg, fields),
  currentTrace: () => Logger.currentTrace(),
  nextTraceId: (provided) => Logger.nextTraceId(provided),
  withTrace: (traceId, fn) => log.withTrace(traceId, fn),
};

/** 环境能力：委托 KernelEnv（env 单入口不变）。 */
const env: HostEnv = {
  current: () => KernelEnv.current(),
  raw: (name: EnvName) => KernelEnv.raw(name),
  text: (name: EnvName, fallback?: string) => KernelEnv.text(name, fallback),
  int: (name: EnvName, fallback: number, min?: number) => KernelEnv.int(name, fallback, min),
  bool: (name: EnvName, fallback: boolean) => KernelEnv.bool(name, fallback),
  childProcess: () => KernelEnv.childProcess(),
  withSnapshot: (environment, execute) => KernelEnv.withSnapshot(environment, execute),
};

/** 端口能力：委托 SafePort。 */
const ports: HostPorts = {
  acquire: (host) => SafePort.acquire(host),
  isBlocked: (port) => SafePort.isBlocked(port),
};

/** 鉴权能力：工厂委托 ServerAuthGuard 构造，静态判定委托同名方法。 */
const auth: HostAuth = {
  create: (token, allowedOrigins, allowedHosts): HostAuthGuard => {
    const guard = new ServerAuthGuard(token, allowedOrigins, allowedHosts);
    return {
      enabled: guard.enabled,
      verify: (request: HostAuthRequest, allowQueryToken?: boolean) =>
        guard.verify(request as IncomingMessage, allowQueryToken),
    };
  },
  normalizeHost: (host) => ServerAuthGuard.normalizeHost(host),
  bindHostAllowList: (bindHost) => ServerAuthGuard.bindHostAllowList(bindHost),
  isLoopback: (host) => ServerAuthGuard.isLoopback(host),
  assertBindSafe: (host, token) => ServerAuthGuard.assertBindSafe(host, token),
  generateToken: () => ServerAuthGuard.generateToken(),
  cookieHeader: (token) => ServerAuthGuard.cookieHeader(token),
  tokenEnv: ENV.serveToken, // 与 ServerAuthGuard.TOKEN_ENV 同值（登记表唯一真源）
  cookieName: ServerAuthGuard.COOKIE_NAME,
  defaultHost: ServerAuthGuard.DEFAULT_HOST,
};

export const hostServices = Object.freeze({ auth, env, log: logger, ports });

/** 独立 SDK 入口与内核内嵌工作台共用的宿主装配。 */
export class WorkbenchHostFactory {
  public create(): WorkbenchHost {
    return {
      ...hostServices,
      bracketedHost: host => ServerAuthGuard.bracketedHost(host),
      verifyAudit: (pack, trust) => AuditPacks.verify(pack, trust),
    };
  }
}
