import type { DoctorCheck } from '../../contracts/ports/runtime/doctorCheck.ts';
import type { DoctorReport } from '../../contracts/ports/runtime/doctorReport.ts';
import type { AttestKernelCapabilities } from '../bootstrap/attestKernelTypes/attestKernelCapabilities.ts';

/**
 * 内核侧 DoctorReport 构建器：只读取已生效的 capabilities 与能力表，
 * 不重新探测、不猜测配置意图，确保报告与 capabilities() 逐项同源。
 */
export class DoctorReportBuilder {
  public constructor(
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  /** 由能力清单生成诊断报告。 */
  public build(capabilities: AttestKernelCapabilities): DoctorReport {
    const checks: DoctorCheck[] = [
      DoctorReportBuilder.modelCheck(capabilities),
      DoctorReportBuilder.receiptCheck(capabilities),
      DoctorReportBuilder.networkCheck(capabilities),
      DoctorReportBuilder.sandboxCheck(capabilities),
      DoctorReportBuilder.semanticRecallCheck(capabilities),
      DoctorReportBuilder.workbenchCheck(capabilities),
      DoctorReportBuilder.securityPostureCheck(capabilities),
    ];
    return {
      version: 1,
      generatedAt: this.clock(),
      checks,
      summary: DoctorReportBuilder.format(checks),
    };
  }

  private static modelCheck(c: AttestKernelCapabilities): DoctorCheck {
    const real = c.model !== 'mock' && c.model !== 'mock-model';
    return {
      id: 'model',
      severity: real ? 'ok' : 'warning',
      detail: `model=${c.model}`,
      actionable: real ? '' : '注入真实模型端口；Mock 模型不作可靠性结论',
    };
  }

  private static receiptCheck(c: AttestKernelCapabilities): DoctorCheck {
    const receipts = c.receipts;
    if (receipts === undefined) {
      return { id: 'receipts', severity: 'warning', detail: '未装配回执链', actionable: '启用 receipts 以获得可复核证据' };
    }
    const anchored = receipts.anchored;
    return {
      id: 'receipts',
      severity: anchored ? 'ok' : 'warning',
      detail: `signed=${String(receipts.signed)} anchored=${String(anchored)} count=${String(receipts.count)}`,
      actionable: anchored ? '' : '配置 RFC3161/witness 锚以避免自签自证',
    };
  }

  private static networkCheck(c: AttestKernelCapabilities): DoctorCheck {
    const net = c.networkIsolation;
    return {
      id: 'network-isolation',
      severity: net.level === 'hard-block' ? 'ok' : net.level === 'none' ? 'warning' : 'error',
      detail: `level=${net.level} basis=${net.basis}`,
      actionable: net.canaryHint || net.limitations.join('；'),
    };
  }

  private static sandboxCheck(c: AttestKernelCapabilities): DoctorCheck {
    const isolated = c.sandbox !== 'passthrough' && c.sandbox !== 'PolicySandbox';
    return {
      id: 'sandbox',
      severity: isolated ? 'ok' : 'warning',
      detail: `sandbox=${c.sandbox}`,
      actionable: isolated ? '' : '当前为策略/透传沙箱，不是 OS 级隔离；需要强隔离时注入 bwrap/landlock/windows-native',
    };
  }

  private static semanticRecallCheck(c: AttestKernelCapabilities): DoctorCheck {
    const { requested, active } = c.semanticRecall;
    const degraded = requested && !active;
    return {
      id: 'semantic-recall',
      severity: degraded ? 'error' : 'ok',
      detail: `requested=${String(requested)} active=${String(active)}`,
      actionable: degraded ? '语义召回已请求但嵌入端口缺失，当前降级为 BM25-only' : '',
    };
  }

  private static workbenchCheck(c: AttestKernelCapabilities): DoctorCheck {
    const enabled = c.securityPosture.workbenchEnabled;
    const risk = enabled && !c.securityPosture.workbenchToken;
    return {
      id: 'workbench',
      severity: risk ? 'warning' : 'ok',
      detail: `enabled=${String(enabled)} token=${String(c.securityPosture.workbenchToken)}`,
      actionable: risk ? '非回环访问须配置 Bearer 令牌与 authorizeSession' : '',
    };
  }

  private static securityPostureCheck(c: AttestKernelCapabilities): DoctorCheck {
    const guard = c.securityPosture.promptInjectionGuard;
    return {
      id: 'security-posture',
      severity: guard === 'enforce' ? 'ok' : 'warning',
      detail: `promptInjectionGuard=${guard} intentPolicy=${c.securityPosture.intentPolicy} rbac=${String(c.securityPosture.rbac)}`,
      actionable: guard === 'enforce' ? '' : 'strict 档应启用 promptInjectionGuard=enforce',
    };
  }

  /** 人可读摘要：与机读 checks 同源。 */
  public static format(checks: readonly DoctorCheck[]): string {
    return checks.map((check) => {
      const head = `[${check.severity}] ${check.id}: ${check.detail}`;
      return check.actionable === '' ? head : `${head}\n  -> ${check.actionable}`;
    }).join('\n');
  }
}
