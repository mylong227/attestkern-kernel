import type { NetworkIsolationBackendPort } from '../../../contracts/ports/runtime/sandbox/networkIsolationBackendPort.ts';
import type { NetworkIsolationBackendVerdict } from '../../../contracts/ports/runtime/sandbox/networkIsolationBackendVerdict.ts';
import type { NetworkIsolationCapability } from '../../../contracts/ports/runtime/sandbox/networkIsolationCapability.ts';
import type { NetworkIsolationProbe } from '../../../contracts/ports/runtime/sandbox/networkIsolationProbe.ts';

/** 探测结果被视为新鲜的最大年龄（毫秒）；超期需重跑 canary，不沿用旧证据。 */
const MAX_PROBE_AGE_MS = 5 * 60 * 1000;

/**
 * 网络隔离后端解析器（B+ 方案 P2 预留端口，不默认绑定任何 OS 后端）。
 *
 * 与 {@link SandboxCapabilityTable.withCanary} 互补：后者只接受裸布尔，无证据链；本解析器要求
 * 宿主通过 {@link NetworkIsolationBackendPort} 注入**带证据的 canary 结果**，并把「能否升级为
 * OS 级 hard-block」做成 fail-closed 的可机读裁决。内核不 spawn、不绑 WFP/MXC/Landlock，
 * 后端实现与凭据留在边界外——满足文档「保留端口，不默认绑定」。
 *
 * 全部失败路径都返回 `promoted: false` 且保留基线能力（advisory/none），绝不伪造硬阻断。
 */
export class NetworkIsolationBackendResolver {
  /** 纯静态类：禁止实例化。 */
  /* v8 ignore next */
  private constructor() {}

  /**
   * 解析后端探测结果。
   *
   * @param backend 宿主注入的后端（可缺省 = 无后端，fail-closed）。
   * @param probe 已执行的探测结果（同步传入；异步执行由宿主负责）。
   * @param baseline 未升级时的能力自述（通常来自 SandboxCapabilityTable.networkIsolation）。
   * @param platform 当前平台（默认 process.platform）。
   * @param nowMs 当前时间戳（注入式，便于过期判定的单测）。
   */
  public static resolve(
    backend: NetworkIsolationBackendPort | undefined,
    probe: NetworkIsolationProbe | undefined,
    baseline: NetworkIsolationCapability,
    platform = process.platform,
    nowMs = Date.now(),
  ): NetworkIsolationBackendVerdict {
    const reasons: string[] = [];
    if (backend === undefined || backend === null) {
      reasons.push('NO_BACKEND');
      return { capability: baseline, reasons, promoted: false };
    }
    if (backend.platform !== platform) {
      reasons.push('PLATFORM_MISMATCH');
      return { capability: baseline, reasons, promoted: false };
    }
    if (typeof backend.backendId !== 'string' || backend.backendId.trim() === '') {
      reasons.push('INVALID_BACKEND_ID');
      return { capability: baseline, reasons, promoted: false };
    }
    const failure = NetworkIsolationBackendResolver.probeFailure(probe, nowMs);
    if (failure !== undefined) {
      reasons.push(failure);
      return { capability: baseline, reasons, promoted: false };
    }
    // 走到这里 probe 必为非 undefined 且通过全部守卫（TS 收窄由 probeFailure 的 undefined 语义保证）。
    const good = probe as NetworkIsolationProbe;
    return {
      capability: {
        platform,
        level: 'hard-block',
        basis: `${backend.backendId} canary + ${good.basis}`.trim(),
        osEnforced: true,
        limitations: [],
        canaryHint: '',
      },
      reasons,
      promoted: true,
    };
  }

  /** 探测结果不通过时返回机读原因；通过返回 undefined。 */
  private static probeFailure(probe: NetworkIsolationProbe | undefined, nowMs: number): string | undefined {
    if (probe === undefined || typeof probe !== 'object') return 'NO_PROBE';
    if (typeof probe.error === 'string' && probe.error.trim() !== '') return 'PROBE_ERROR';
    if (probe.passed !== true) return 'PROBE_NOT_PASSED';
    if (typeof probe.evidence !== 'string' || probe.evidence.trim() === '') return 'NO_EVIDENCE';
    if (typeof probe.basis !== 'string' || probe.basis.trim() === '') return 'NO_BASIS';
    const probedAt = Date.parse(probe.probedAt);
    if (!Number.isFinite(probedAt)) return 'INVALID_TIMESTAMP';
    if (nowMs - probedAt > MAX_PROBE_AGE_MS || probedAt - nowMs > 0) return 'STALE_PROBE';
    return undefined;
  }
}
