import { ConsoleEventPort } from '../adapters/event/consoleEventPort.ts';
import { TraceExporterAssembly } from '../observability/traceExporterAssembly.ts';
import { PolicySandbox } from '../adapters/sandbox/policySandbox.ts';
import { LinuxLandlockSandbox } from '../adapters/sandbox/linuxLandlockSandbox.ts';
import { WindowsNativeSandbox } from '../adapters/sandbox/windowsNativeSandbox.ts';
import { MacOsSeatbeltSandbox } from '../adapters/sandbox/macosSeatbeltSandbox.ts';
import { SandboxCapabilityTable } from '../adapters/sandbox/sandboxCapabilityTable.ts';
import { ConfigError } from './configError.ts';
import { log } from '../util/logger.ts';
import { DenyEscalation } from '../adapters/escalation/denyEscalation.ts';
import { FAIL_CLOSED_ELEVATED_SANDBOX } from '../core/toolGate.ts';
import { Bm25MemoryIndex } from '../adapters/retrieval/bm25MemoryIndex.ts';
import { MemoryTodo } from '../adapters/todo/memoryTodo.ts';
import { MemoryPlan } from '../adapters/plan/memoryPlan.ts';
import { ToolResultSpiller } from '../context/toolResultSpiller.ts';
import { TurnDiffTracker } from '../core/turnDiffTracker.ts';
import { ToolDiscovery } from '../search/toolDiscovery.ts';

import { configBuilder } from './configBuilder.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import type { OmniHarnessConfig } from '../../contracts/ports/config/omniHarnessConfig.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { CorePorts } from '../../contracts/ports/config/corePorts.ts';
import type { ApprovalPort } from '../../contracts/ports/runtime/approval.ts';
import type { CalibratedAutonomyPort } from '../../contracts/ports/security/calibrationFeed.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import { CalibratedAutonomyConfigValidator } from './calibratedAutonomyConfigValidator.ts';
import { CalibratedApprovalPort } from '../core/loop/stepCalibratedApproval.ts';
import { AutonomyCalibrator } from '../security/autonomyCalibrator.ts';

/** 原 `CorePorts` 声明已搬入 `ports/config/corePorts.ts`（G25 收尾，契约归 ports）；此处桶再导出保持公共 API 面不变。 */
export type { CorePorts } from '../../contracts/ports/config/corePorts.ts';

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
  public static assembleCorePorts(partial: OmniHarnessConfig): CorePortsAssembly {
    // 沙箱缺省 = **fail-closed 探测**（2026-11-04，盘点 BLOCKER：旧缺省 PolicySandbox 是
    // 危险命令黑名单——未列举的命令放行，不是 fail-closed；PLAN §7.1 方案 A）：
    //  1. 显式注入 sandbox ⇒ 原样（调用方自主）；
    //  2. 未注入 ⇒ 探测本机 OS 级隔离（Windows RestrictedToken / Linux Landlock /
    //     bwrap / unshare / seatbelt / 容器），可用即构造之；
    //  3. 探测不到任何 OS 隔离 ⇒ **构造失败**（ConfigError）——「缺省拒绝」的最终含义：
    //     宁可不起跑，也不在全无隔离的状态下放行 shell/写文件。
    // 需要黑名单口径的调用方显式传 `new PolicySandbox({ workspaceRoot })`。
    const sandbox = partial.sandbox ?? CorePortsAssembler.probeDefaultSandbox(partial.workspaceRoot);
    const approvals = configBuilder.buildApprovals(partial, sandbox);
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
        })
      : undefined;
    const effectiveApprovals: ApprovalPort = calibratedApproval ?? approvals;
    // M94「spill 与 trim 不叠加」的语义复核（review-r13 P1-1，跨字段 fail-closed）：
    // 构建期 trim 阈值 = `ContextShapers.DEFAULT_MAX_TOOL_CHARS`（24,000 字符，触发条件
    // 是**大于**它）；UTF-8 每字符 ≥ 1 字节 ⇒ 预览字符数 ≤ previewBytes，故
    // previewBytes ≤ 该阈值即可保证外溢预览恒不被构建期二次裁剪（同一内容不重复处理）。
    // 宿主覆盖超限即拒绝装配（ConfigError），不做静默钳制。
    const previewBytes = partial.spillPreviewBytes ?? DEFAULT_SPILL_PREVIEW_BYTES;
    if (previewBytes > SPILL_PREVIEW_BYTES_CEILING) {
      throw new ConfigError(
        KernelTexts.get('corePortsAssembler.spillPreviewCeiling.error.1', {
          arg0: String(previewBytes),
          arg1: String(SPILL_PREVIEW_BYTES_CEILING),
        }),
      );
    }
    const spill = configBuilder.buildSpill(partial);
    const spiller = new ToolResultSpiller(spill, {
      maxInlineBytes: partial.spillMaxInlineBytes ?? DEFAULT_SPILL_MAX_INLINE_BYTES,
      previewBytes,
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
    const turnDiff = partial.turnDiff !== false;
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
        // 拒绝的 `curl http://… -o .omniharness/x.sh` 会被自动放行（fail-open）。
        // 现在缺省复用 ToolGate 的 FAIL_CLOSED_ELEVATED_SANDBOX（恒拒绝升级）：
        // 要真全权必须显式注入 elevatedSandbox（`--elevated-sandbox passthrough` 等）。
        elevatedSandbox: partial.elevatedSandbox ?? FAIL_CLOSED_ELEVATED_SANDBOX,
        turnDiff,
        turnDiffTracker,
        hooks:
          turnDiffTracker === undefined
            ? undefined
            : configBuilder.buildHooks(turnDiffTracker, partial.workspaceRoot),
      },
      calibratedApproval,
    };
  }
  /**
   * 缺省沙箱探测（M6.3，m6-sandbox-failclosed；PLAN §7.1 方案 A 的诚实收窄）。
   *
   * 探测顺序（第一个可用者获胜）：
   *  1. Linux Landlock（进程级内核强制——probe 四条件全过才 available）；
   *  2. Windows 原生写隔离（omni-cli 内核在 PATH/OMNI_CLI_BIN）；
   * 都不可用时：**strict 模式（OMNI_SANDBOX_STRICT=1）抛 ConfigError**——宁可不起跑，
   * 不放行；非 strict 落回 PolicySandbox（危险命令黑名单），并以 warn **明说**这不是隔离
   * （SandboxManager 2026-10-18 审查结论：假隔离比黑名单更糟，故不假称）。
   * @param workspaceRoot 工作区根（Landlock 探测需要）。
   * @returns 探测到的沙箱端口。
   */
  public static probeDefaultSandbox(workspaceRoot: string): SandboxPort {
    const platform = process.platform;
    if (platform === 'linux') {
      const report = new LinuxLandlockSandbox(workspaceRoot).probe();
      if (report.available) {
        log.info('sandbox.default.landlock', { abi: report.landlockAbi });
        return new LinuxLandlockSandbox(workspaceRoot);
      }
    }
    if (platform === 'win32') {
      const table = SandboxCapabilityTable.describe(workspaceRoot).find(
        (entry) => entry.profile === 'windows-native',
      );
      if (table?.real === true) {
        log.info('sandbox.default.windows_native', {});
        return new WindowsNativeSandbox(workspaceRoot);
      }
    }
    // 2026-11-07 审计 P1-44：macOS 上 seatbelt 适配器一直存在，却不进缺省探测链——
    // 零配置拿不到 OS 级隔离。与 landlock / windows-native 同口径：可用即用。
    if (platform === 'darwin') {
      const seatbelt = new MacOsSeatbeltSandbox(workspaceRoot);
      if (seatbelt.isAvailable()) {
        log.info('sandbox.default.seatbelt', {});
        return seatbelt;
      }
    }
    if (process.env['OMNI_SANDBOX_STRICT'] === '1') {
      throw new ConfigError(
        KernelTexts.get('corePortsAssembler.probeDefaultSandbox.error.1') +
          (platform === 'linux'
            ? KernelTexts.get('corePortsAssembler.probeDefaultSandbox.error.2')
            : platform === 'darwin'
              ? KernelTexts.get('corePortsAssembler.probeDefaultSandbox.error.3')
              : KernelTexts.get('corePortsAssembler.probeDefaultSandbox.error.4')) +
          KernelTexts.get('corePortsAssembler.probeDefaultSandbox.error.5'),
      );
    }
    log.warn('sandbox.default.fallback_policy', {
      note: KernelTexts.get('corePortsAssembler.probeDefaultSandbox.note.1'),
    });
    return new PolicySandbox({ workspaceRoot });
  }
}

/** Spill 默认参数（#74：超大工具输出外溢，避免撑爆上下文）。 */
const DEFAULT_SPILL_MAX_INLINE_BYTES = 16384;
const DEFAULT_SPILL_PREVIEW_BYTES = 2048;

/**
 * 外溢预览字节上限（M94 不叠加口径的装配期守卫，review-r13 P1-1）：
 * = `ContextShapers.DEFAULT_MAX_TOOL_CHARS`（24,000 字符，构建期 trim 触发阈值）。
 * previewBytes ≤ 它 ⇒ 预览字符 ≤ 阈值 ⇒ 已外溢内容恒不被构建期二次裁剪。
 */
const SPILL_PREVIEW_BYTES_CEILING = 24_000;

/** `read_file` 专用外溢参数：正文是模型要改的代码，阈值比 shell/grep 宽。 */
const DEFAULT_READ_FILE_MAX_INLINE_BYTES = 48 * 1024;
const DEFAULT_READ_FILE_PREVIEW_BYTES = 8 * 1024;

/** 基础设施端口的装配结果：切片 + 燧专用内部件。 */
export interface CorePortsAssembly {
  /** 并入 `ResolvedConfig` 的端口切片。 */
  readonly ports: CorePorts;
  /** 校准放行端口（M45 观测 + M47 证据；`calibratedAutonomy.enabled` 时装配；缺省 off）。 */
  readonly calibratedApproval: CalibratedAutonomyPort | undefined;
}
