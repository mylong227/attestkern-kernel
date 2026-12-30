import { DenyEscalation } from '../security/install/approval.ts';
import { AdapterCombinationGuard, ContextTaintEvaluator, ToolRiskScorerPort } from '../security/install/policies.ts';
import { ConsoleEventPort } from '../receipts/install/events.ts';
import { MemoryPlan, MemoryTodo } from '../adapters/tool/install/turn.ts';
import { Bm25MemoryIndex, ToolResultSpiller, ToolDiscovery } from '../context/install/search.ts';
import {
  LinuxLandlockSandbox,
  IsolationGuard,
  MacOsSeatbeltSandbox,
  SandboxCapabilityTable,
  WindowsNativeSandbox,
} from '../security/install/sandboxes.ts';
import { PolicySandbox } from '../security/api/sandbox.ts';
import { FAIL_CLOSED_ELEVATED_SANDBOX } from '../core/api/toolPolicy.ts';
import { TurnDiffTracker, CalibratedApprovalPort } from '../core/install/turn.ts';
import { TraceExporterAssembly } from '../observability/install/tracing.ts';
import { log } from '../util/api/logging.ts';
import { ConfigError } from './configError.ts';

import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { MinimumIsolation } from '../../contracts/ports/config/minimumIsolation.ts';
import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { AutonomyCalibrator } from '../security/api/risk.ts';
import { CalibratedAutonomyConfigValidator } from './calibratedAutonomyConfigValidator.ts';
import { ToolExecutionProjection } from './slices/toolExecutionProjection.ts';
import { configBuilder } from './configBuilder.ts';
import type { CorePortsAssembly } from "./corePortsAssembler/corePortsAssembly.ts";
import type { SandboxProbeInput } from "./corePortsAssembler/sandboxProbeInput.ts";
import { KernelEnv } from './kernelEnv.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';

/** 原 `CorePorts` 声明已搬入 `ports/config/corePorts.ts`（G25 收尾，契约归 ports）；此处桶再导出保持公共 API 面不变。 */
export type { CorePorts } from '../../contracts/ports/config/corePorts.ts';
export type { CorePortsAssembly } from "./corePortsAssembler/corePortsAssembly.ts";

/**
 * CorePortsAssembler —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class CorePortsAssembler {
  /**
   * 装配基础设施端口切片（组合根一侧）。
   *
   * 把「沙箱 → 审批 → 外溢 → 事件/待办/计划/检索/提权 → 变更追踪」这条与具体能力无关的
   * 通用装配链收敛为单次调用，供 `ConfigFactory` 编排。所有默认实现取「fail-closed」最保守侧
   * （提权复核沙箱缺省**不可提权**——2026-11-08 审计 P1 从「缺省 policy」改为 fail-closed），
   * 需真正全权时由调用方显式覆盖。
   *
   * @param partial 未解析的运行配置（用户注入优先，缺省落内置实现）。
   * @returns 端口切片 + 涡环包适配器（未启用时为 undefined）。
   */
  public static assembleCorePorts(
    partial: AttestConfig,
    execution = ToolExecutionProjection.of(partial),
    minimumIsolation?: MinimumIsolation,
  ): CorePortsAssembly {
    // 沙箱缺省 = **fail-closed 探测**（2026-11-04，盘点 BLOCKER：旧缺省 PolicySandbox 是
    // 危险命令黑名单——未列举的命令放行，不是 fail-closed；PLAN §7.1 方案 A）：
    //  1. 显式注入 sandbox ⇒ 原样（调用方自主）；
    //  2. 未注入 ⇒ 探测本机 OS 级隔离（Windows RestrictedToken / Linux Landlock /
    //     bwrap / unshare / seatbelt / 容器），可用即构造之；
    //  3. 探测不到任何 OS 隔离 ⇒ **构造失败**（ConfigError）——「缺省拒绝」的最终含义：
    //     宁可不起跑，也不在全无隔离的状态下放行 shell/写文件。
    // 需要黑名单口径的调用方显式传 `new PolicySandbox({ workspaceRoot })`。
    const backend = partial.sandbox ?? CorePortsAssembler.probeDefaultSandbox(partial.workspaceRoot);
    const approvals = configBuilder.buildApprovals(partial, backend);
    // S1 安全组合裁决（2026-12-10 审计）：放权审批 × 非隔离沙箱的组合在装配期拒绝——
    // 组合语义冲突必须单点裁决（AdapterCombinationGuard 类注释含完整规则与修正方式）。
    AdapterCombinationGuard.verify(approvals, backend, partial.riskAcknowledgement, 'CorePortsAssembler');
    const bind = (port: SandboxPort): SandboxPort => {
      const guard = new IsolationGuard(port, minimumIsolation ?? {
        trust: 'unknown', policyVersion: 'workspace-unknown-v1', required: [],
      }, {
        root: partial.workspaceRoot, now: Date.now, platform: process.platform,
      });
      const status = guard.inspect();
      if (minimumIsolation && !status.satisfied) {
        throw new ConfigError('命令隔离证据失效或缺少必要能力 ' + status.missing.join(', '));
      }
      return guard;
    };
    const sandbox = bind(backend);
    // M45 校准自主性：enabled ⇒ 审批端口包一层共形放行装饰器（**唯一统计放权点**）。
    // 缺省 off（放权是风险面，显式开启）；off/校准不足/超阈全部逐字节透传内层端口。
    // 绝对面（沙箱/计划/污点/委托/规则 deny）在 ToolGate 其他门禁层，本层永不放松。
    const calibrationConfig = CalibratedAutonomyConfigValidator.resolve(partial.calibratedAutonomy);
    const calibratedApproval: CalibratedApprovalPort | undefined = calibrationConfig.enabled
      ? new CalibratedApprovalPort(approvals, {
          calibrator: new AutonomyCalibrator(
            {
              READ_ONLY: { alpha: calibrationConfig.alpha.READ_ONLY },
              STATE_MUTATING: { alpha: calibrationConfig.alpha.STATE_MUTATING },
              PRIVILEGED_ACTUATE: { alpha: calibrationConfig.alpha.PRIVILEGED_ACTUATE },
            },
            calibrationConfig.minCalibration,
          ),
          // 阶段4-d-6-b（ADR-007）：风险评分/污点评估经端口注入（实现住 security，组合根装配）。
          riskScorer: new ToolRiskScorerPort(),
          taint: new ContextTaintEvaluator(),
        }, log)
      : undefined;
    const effectiveApprovals: ApprovalPort = calibratedApproval ?? approvals;
    const spill = configBuilder.buildSpill(partial);
    const spiller = new ToolResultSpiller(spill, {
      maxInlineBytes: execution.spillMaxInlineBytes,
      previewBytes: execution.spillPreviewBytes,
      // `read_file` 的正文是模型要改的代码：16 KiB 外溢 + 2 KiB 预览会把 30 KiB 文件压成
      // 约 50 行。给它更宽的 48 KiB/8 KiB；shell/grep 仍用 16 KiB/2 KiB 的错误优先预览。
      // 可用 `--spill-bytes` / `--spill-preview` 全局覆盖，此处只对未显式覆盖的 read_file 生效。
      ...(partial.spillMaxInlineBytes === undefined && partial.spillPreviewBytes === undefined
        ? {
            toolPolicies: {
              [TOOL_NAMES.readFile]: {
                maxInlineBytes: DEFAULT_READ_FILE_MAX_INLINE_BYTES,
                previewBytes: DEFAULT_READ_FILE_PREVIEW_BYTES,
              },
            },
          }
        : {}),
    });
    const { turnDiff } = execution;
    const turnDiffTracker = turnDiff ? new TurnDiffTracker() : undefined;
    return {
      ports: {
        sandbox,
        approvals: effectiveApprovals,
        spill,
        spiller,
        // 可观测性接线（OTLP）：设了 OTEL_EXPORTER_OTLP_ENDPOINT 才包一层 span 收集器，
        // 否则**原样返回**（零行为变更）。CLI / 服务端 / 子代理共用本装配点，故一处接线全覆盖。
        events: TraceExporterAssembly.wrap(partial.events ?? new ConsoleEventPort()),
        todo: partial.todo ?? new MemoryTodo(),
        plan: partial.plan ?? new MemoryPlan(),
        userResponder: partial.userResponder ?? configBuilder.autoUserResponder(),
        planMode: partial.planMode ?? false,
        discovery: new ToolDiscovery(),
        retrieval: partial.retrieval ?? new Bm25MemoryIndex(),
        escalation: partial.escalation ?? new DenyEscalation(),
        // #G3/G4 提权复核沙箱：**缺省不可提权**（2026-11-08 审计 P1）。
        // 旧实现缺省成 PolicySandbox（危险命令黑名单）——当基础沙箱是 RestrictedSandbox 时，
        // 「提权后」反而比基础更宽松，`escalation: auto` 只挡 5 个前缀，于是被 restricted
        // 拒绝的 `curl http://… -o .attestkern/x.sh` 会被自动放行（fail-open）。
        // 现在缺省复用 ToolGate 的 FAIL_CLOSED_ELEVATED_SANDBOX（恒拒绝升级）：
        // 要真全权必须显式注入 elevatedSandbox（`--elevated-sandbox passthrough` 等）。
        elevatedSandbox: partial.elevatedSandbox ? bind(partial.elevatedSandbox) : FAIL_CLOSED_ELEVATED_SANDBOX,
        turnDiff,
        turnDiffTracker,
        hooks:
          turnDiffTracker === undefined
            ? undefined
            : configBuilder.buildHooks(turnDiffTracker, partial.workspaceRoot, {
                names: partial.tools ? 'all' : partial.extraTools?.map(tool => tool.definition.name) ?? [],
                begin: backend.observeExtensionWrites?.bind(backend),
              }),
      },
      calibratedApproval,
    };
  }
  /**
   * 缺省沙箱探测（M6.3，m6-sandbox-failclosed；PLAN §7.1 方案 A 的诚实收窄）。
   *
   * 探测顺序（第一个可用者获胜）：
   *  1. Linux Landlock（进程级内核强制——probe 四条件全过才 available）；
   *  2. Windows 原生写隔离（attestkern-cli 内核在 PATH/ATTESTKERN_CLI_BIN）；
   * 都不可用时：**strict 模式（ATTESTKERN_SANDBOX_STRICT=1）抛 ConfigError**——宁可不起跑，
   * 不放行；非 strict 落回 PolicySandbox（危险命令黑名单），并以 warn **明说**这不是隔离
   * （SandboxManager 2026-10-18 审查结论：假隔离比黑名单更糟，故不假称）。
   * @param workspaceRoot 工作区根（Landlock 探测需要）。
   * @param probe 探测注入（缺省全走真实探测；测试用确定性输入覆盖「有/无隔离」两种机器）。
   * @returns 探测到的沙箱端口。
   */
  public static probeDefaultSandbox(workspaceRoot: string, probe: SandboxProbeInput = {}): SandboxPort {
    const platform = probe.platform ?? process.platform;
    if (platform === 'linux') {
      const landlock = new LinuxLandlockSandbox(workspaceRoot);
      const available = probe.landlockAvailable ?? landlock.probe().available;
      if (available) {
        log.info('sandbox.default.landlock', {});
        return landlock;
      }
    }
    if (platform === 'win32') {
      const available =
        probe.windowsNativeAvailable ??
        SandboxCapabilityTable.describe(workspaceRoot).find((entry) => entry.profile === 'windows-native')?.real === true;
      if (available) {
        log.info('sandbox.default.windows_native', {});
        return new WindowsNativeSandbox(workspaceRoot);
      }
    }
    // 2026-11-07 审计 P1-44：macOS 上 seatbelt 适配器一直存在，却不进缺省探测链——
    // 零配置拿不到 OS 级隔离。与 landlock / windows-native 同口径：可用即用。
    if (platform === 'darwin') {
      const seatbelt = new MacOsSeatbeltSandbox(workspaceRoot);
      if (probe.seatbeltAvailable ?? seatbelt.isAvailable()) {
        log.info('sandbox.default.seatbelt', {});
        return seatbelt;
      }
    }
    if (KernelEnv.raw(ENV.sandboxStrict) === '1') {
      throw new ConfigError(
        `ATTESTKERN_SANDBOX_STRICT=1 但本机探测不到可用 OS 级隔离` +
          (platform === 'linux'
            ? `（Landlock 不可用）`
            : platform === 'darwin'
              ? `（sandbox-exec 不可用）`
              : `（attestkern-cli 内核不在位）`) +
          `——fail-closed：显式注入 SandboxPort 或关闭 strict 后再启动`,
      );
    }
    log.warn('sandbox.default.fallback_policy', {
      note: '无可用 OS 沙箱，使用工作区路径策略并禁用命令。请显式配置命令沙箱。',
    });
    return new PolicySandbox({ workspaceRoot, allowCommands: false });
  }
}

/** `read_file` 专用外溢参数：正文是模型要改的代码，阈值比 shell/grep 宽。 */
const DEFAULT_READ_FILE_MAX_INLINE_BYTES = 48 * 1024;
const DEFAULT_READ_FILE_PREVIEW_BYTES = 8 * 1024;
