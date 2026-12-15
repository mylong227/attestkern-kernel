/**
 * 沙箱后端**统一能力自述**：把「哪个后端在本机能真跑、依据是什么、跑不了怎么办」变成一份
 * 可复现、可输出的数据，而不是散落在文档里的一句话。
 *
 * ## 为什么需要它
 *
 * 本仓的 OS 级沙箱长期处于「实现存在但没有真机证据」的状态：`bwrap` / `sandbox-exec` 是真实现
 * （探测不到二进制即 fail-closed），`landlock` 有严格探测 + helper 委派，`restricted` 在 Windows 上
 * 真跑，但这些结论此前只写在代码注释与 README 里——**没人能在机器上把它复现出来**，
 * 于是「占位」与「真实现」在叙事上等价，审计只能靠人读代码。
 *
 * 本表把判定集中到一处，并保证两件事：
 * 1. **同源**：判定逻辑与运行时后端一致（平台 + 二进制探测 + Landlock 探测报告），不另写一套；
 * 2. **可输出**：{@link SandboxCapabilityTable.format} 产出人可读表格，供 `attestkern doctor` 直接打印。
 *
 * 探测**不 spawn 任何进程**（只做文件系统/环境判定），因此该表可以在任何平台、任何权限下安全生成。
 */
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { SandboxCapabilityEntry } from '../../../contracts/ports/runtime/sandbox/sandboxCapabilityEntry.ts';
import type { SandboxProfile } from '../../../contracts/ports/runtime/sandbox/sandboxProfile.ts';
import { KernelEnv } from '../../config/kernelEnv.ts';
import { AttestCliLocator } from '../../native/attestCliLocator.ts';
import { ReportTexts } from '../../util/reportTexts/reportTexts.ts';
import type { LandlockProbeReport } from './linuxLandlockSandbox.ts';
import { LinuxLandlockSandbox } from './linuxLandlockSandbox.ts';
import type { SandboxCapabilityInput } from "./sandboxCapabilityTable/sandboxCapabilityInput.ts";
import type { NetworkIsolationCapability } from '../../../contracts/ports/runtime/sandbox/networkIsolationCapability.ts';

export type { SandboxCapabilityEntry } from '../../../contracts/ports/runtime/sandbox/sandboxCapabilityEntry.ts';
export type { SandboxCapabilityInput } from "./sandboxCapabilityTable/sandboxCapabilityInput.ts";

/**
 * 沙箱后端能力表（无状态，纯静态）。
 */
export class SandboxCapabilityTable {
  /** 已配置客户端的可核对出口档位；不把代理变量当作 OS 封锁。 */
  public static egress(options: Pick<import('../../../contracts/ports/runtime/sandbox/networkEgressOptions.ts').NetworkEgressOptions, 'mode' | 'proxyPort'> = {}): 'proxy' | 'blocked' | 'none' {
    if (options.mode === 'blocked') return 'blocked';
    return (options.proxyPort ?? 0) > 0 ? 'proxy' : 'none';
  }

  /**
   * 网络出口隔离的机器可读自述：区分 OS 强制阻断、代理强制、仅建议三档。
   *
   * 判定不 spawn 进程；`hard-block` 只在本机存在 bwrap/unshare 且配置要求 blocked 时申报，
   * Windows 代理变量与 Landlock（仅文件）一律不冒充硬阻断。真实 canary 由宿主执行后
   * 通过 `withCanary` 升级档位。
   */
  public static networkIsolation(
    options: Pick<import('../../../contracts/ports/runtime/sandbox/networkEgressOptions.ts').NetworkEgressOptions, 'mode' | 'proxyPort'> = {},
    platform = process.platform,
    commandExists: (command: string) => boolean = (command) => SandboxCapabilityTable.commandOnPath(command, platform),
  ): NetworkIsolationCapability {
    const limitations: string[] = [];
    const hardBackend = platform === 'linux' && (commandExists('bwrap') || commandExists('unshare'));
    if (hardBackend && options.mode === 'blocked') {
      return {
        platform,
        level: 'hard-block',
        basis: `linux + ${commandExists('bwrap') ? 'bwrap' : 'unshare'} --unshare-net + mode=blocked`,
        osEnforced: true,
        limitations: [],
        canaryHint: '',
      };
    }
    if ((options.proxyPort ?? 0) > 0) {
      limitations.push('代理环境变量仅对遵守它的客户端生效；原生直连未被内核封锁');
    }
    if (platform === 'win32') {
      limitations.push('Windows 原生缺少 OS 级出口强制路由，需 WFP/AppContainer 等后续能力');
    }
    if (platform === 'linux' && !hardBackend) {
      limitations.push('未探测到 bwrap/unshare，无法提供 OS 级网络命名空间隔离');
    }
    if (platform === 'darwin') {
      limitations.push('seatbelt 网络直连阻断尚未有真实 canary 证据');
    }
    const level = options.mode === 'blocked'
      ? 'advisory'
      : (options.proxyPort ?? 0) > 0 ? 'proxy-enforced' : 'none';
    return {
      platform,
      level,
      basis: `mode=${options.mode ?? 'unset'} proxyPort=${String(options.proxyPort ?? 0)}`,
      osEnforced: false,
      limitations,
      canaryHint: '运行 sandbox:canary --real 后可用 withCanary 升级档位',
    };
  }

  /** 宿主用真实 canary 结果升级档位（只允许从非 hard-block 升到 hard-block）。 */
  public static withCanary(
    capability: NetworkIsolationCapability,
    canaryPassed: boolean,
  ): NetworkIsolationCapability {
    if (!canaryPassed || capability.level === 'hard-block') return capability;
    return {
      ...capability,
      level: 'hard-block',
      osEnforced: true,
      basis: `${capability.basis} + real-canary`,
      limitations: [],
      canaryHint: '',
    };
  }
  /** 表内 profile 的顺序（与 `--sandbox` 帮助一致：策略类在前，OS 级在后）。 */
  public static readonly PROFILES: readonly SandboxProfile[] = [
    'passthrough',
    'policy',
    'restricted',
    'windows-native',
    'landlock',
    'seatbelt',
    'bwrap',
    'unshare',
    'wsl-bwrap',
    'container',
  ];

  /* v8 ignore next 2 */
  // 纯静态类：私有构造器，实例化路径刻意不可达。
  private constructor() {}

  /**
   * 生成本机的能力自述表。
   *
   * @param workspaceRoot 工作区根（Landlock 探测需要它来构造后端实例）。
   * @param input 探测输入（可注入，便于跨平台单测）。
   * @returns 各 profile 的能力条目（顺序同 {@link SandboxCapabilityTable.PROFILES}）。
   */
  public static describe(
    workspaceRoot: string,
    input: SandboxCapabilityInput = {},
  ): readonly SandboxCapabilityEntry[] {
    const platform = input.platform ?? process.platform;
    const commandExists =
      input.commandExists ??
      ((command: string): boolean => SandboxCapabilityTable.commandOnPath(command, platform));
    const landlock = input.landlock ?? new LinuxLandlockSandbox(workspaceRoot).probe();
    return [
      ...SandboxCapabilityTable.policyEntries(input.elevated ?? false),
      SandboxCapabilityTable.windowsNativeEntry(platform),
      SandboxCapabilityTable.landlockEntry(landlock),
      ...SandboxCapabilityTable.osEntries(platform, commandExists),
      // P2-2：容器档与平台无关（Docker Desktop / Podman / 原生 docker 皆可），只看运行时二进制。
      SandboxCapabilityTable.containerEntry(commandExists),
    ];
  }

  /**
   * 纯 TS 策略类条目（不依赖任何 OS 能力，故在**所有**平台上都真机可达）。
   *
   * @param elevated 当前进程是否已提权（仅影响 Windows RestrictedToken 的说明）。
   * @returns passthrough / policy / restricted 三条。
   */
  private static policyEntries(elevated: boolean): readonly SandboxCapabilityEntry[] {
    return [
      {
        profile: 'passthrough',
        backend: 'passthrough',
        real: true,
        basis: ReportTexts.sandboxCapability('passthroughBasis'),
        actionable: ReportTexts.sandboxCapability('passthroughActionable'),
      },
      {
        profile: 'policy',
        backend: 'policy',
        real: true,
        basis: ReportTexts.sandboxCapability('policyBasis'),
        actionable: '',
      },
      {
        profile: 'restricted',
        backend: 'restricted',
        real: true,
        basis: ReportTexts.sandboxCapability('restrictedBasis', {
          elevation: elevated
            ? ReportTexts.sandboxCapability('elevationYes')
            : ReportTexts.sandboxCapability('elevationNo'),
        }),
        actionable: elevated ? '' : ReportTexts.sandboxCapability('restrictedActionable'),
      },
    ];
  }

  /**
   * 构造 Windows 原生写隔离条目。
   *
   * 判定只做文件存在性检查（不 spawn）；找不到二进制时如实标不可达并给构建提示。
   * @param platform 当前平台名。
   * @returns 能力条目。
   */
  private static windowsNativeEntry(platform: string): SandboxCapabilityEntry {
    const binary = platform === 'win32' ? AttestCliLocator.tryLocate() : undefined;
    const real = platform === 'win32' && binary !== undefined;
    return {
      profile: 'windows-native',
      backend: 'windows-native',
      real,
      basis:
        platform !== 'win32'
          ? ReportTexts.sandboxCapability('windowsOnlyBasis')
          : binary !== undefined
            ? ReportTexts.sandboxCapability('windowsReadyBasis', { binary })
            : ReportTexts.sandboxCapability('windowsMissingBasis'),
      actionable: real ? '' : ReportTexts.sandboxCapability('windowsBuildActionable'),
    };
  }

  /**
   * 构造 Landlock 条目（判定委托给后端自身的严格探测，保证与运行时同源）。
   *
   * @param landlock Landlock 探测报告。
   * @returns Landlock 能力条目。
   */
  private static landlockEntry(landlock: LandlockProbeReport): SandboxCapabilityEntry {
    return {
      profile: 'landlock',
      backend: 'linux-landlock',
      real: landlock.available,
      basis: landlock.reason,
      actionable: landlock.available ? '' : ReportTexts.sandboxCapability('landlockActionable'),
    };
  }

  /**
   * 构造三个「平台 + 二进制」型 OS 级条目。
   *
   * @param platform 当前平台名。
   * @param commandExists 命令存在性判定。
   * @returns seatbelt / bwrap / unshare 三条。
   */
  private static osEntries(
    platform: string,
    commandExists: (command: string) => boolean,
  ): readonly SandboxCapabilityEntry[] {
    return [
      SandboxCapabilityTable.osEntry(
        'seatbelt',
        'macos-seatbelt',
        platform === 'darwin' && commandExists('sandbox-exec'),
        platform,
        'darwin',
        'sandbox-exec',
        ReportTexts.sandboxCapability('installSeatbelt'),
      ),
      SandboxCapabilityTable.osEntry(
        'bwrap',
        'linux-bwrap',
        platform === 'linux' && commandExists('bwrap'),
        platform,
        'linux',
        'bwrap',
        ReportTexts.sandboxCapability('installBwrap'),
      ),
      SandboxCapabilityTable.osEntry(
        'unshare',
        'linux-unshare',
        platform === 'linux' && commandExists('unshare'),
        platform,
        'linux',
        'unshare',
        ReportTexts.sandboxCapability('installUnshare'),
      ),
      SandboxCapabilityTable.osEntry(
        'wsl-bwrap',
        'wsl-bwrap',
        platform === 'win32' && commandExists('wsl.exe'),
        platform,
        'win32',
        'wsl.exe',
        ReportTexts.sandboxCapability('installWslBwrap'),
      ),
    ];
  }

  /**
   * 构造容器沙箱条目（P2-2）：判定只看 PATH 上的 `docker` / `podman`，与平台无关。
   *
   * 诚实边界（必须写进输出，否则「装了 CLI」会被读成「隔离可用」）：
   * - 本表按纪律**不 spawn 进程**，因此只能证明二进制存在；守护进程是否可连由运行期
   *   `docker version` 探测（`ContainerSandbox.available()`）决定，缺失时 check() fail-closed；
   * - 镜像需可拉取/已预拉取；容器共享宿主内核，**不是 microVM**。
   *
   * @param commandExists 命令存在性判定（注入式，便于跨平台单测）。
   * @returns 容器能力条目。
   */
  private static containerEntry(
    commandExists: (command: string) => boolean,
  ): SandboxCapabilityEntry {
    const docker = commandExists('docker');
    const podman = commandExists('podman');
    if (!docker && !podman) {
      return {
        profile: 'container',
        backend: 'container',
        real: false,
        basis: ReportTexts.sandboxCapability('containerMissingBasis'),
        actionable: ReportTexts.sandboxCapability('containerMissingActionable'),
      };
    }
    const runtime = docker ? 'docker' : 'podman';
    return {
      profile: 'container',
      backend: 'container',
      real: true,
      basis: ReportTexts.sandboxCapability('containerReadyBasis', { runtime }),
      actionable: ReportTexts.sandboxCapability('containerHonestyActionable'),
    };
  }

  /**
   * 把能力表格式化成可读文本（供 `doctor` 直接打印）。
   *
   * @param entries 能力条目（通常来自 {@link SandboxCapabilityTable.describe}）。
   * @returns 多行文本（不含结尾换行）。
   */
  public static format(entries: readonly SandboxCapabilityEntry[]): string {
    const lines: string[] = [ReportTexts.sandboxCapability('tableTitle')];
    lines.push(ReportTexts.sandboxCapability('separator'));
    for (const entry of entries) {
      const state = entry.real
        ? ReportTexts.sandboxCapability('reachable')
        : ReportTexts.sandboxCapability('unreachable');
      lines.push(
        `  ${entry.profile.padEnd(12)} ${entry.backend.padEnd(16)} ${state} ${entry.basis}`,
      );
      if (entry.actionable !== '') {
        const kind = entry.real
          ? ReportTexts.sandboxCapability('hint')
          : ReportTexts.sandboxCapability('actionable');
        lines.push(ReportTexts.sandboxCapability('actionableLine', {
          kind,
          actionable: entry.actionable,
        }));
      }
    }
    return lines.join('\n');
  }

  /**
   * 构造一条 OS 级后端条目（平台 + 二进制两重判定，非目标平台恒不可达）。
   *
   * @param profile profile 名。
   * @param backend 后端名。
   * @param real 是否真机可达（调用方已按平台与二进制判定）。
   * @param platform 当前平台名。
   * @param targetPlatform 该后端要求的平台名。
   * @param binary 该后端依赖的二进制名。
   * @param installHint 二进制缺失时的安装提示。
   * @returns 能力条目。
   */
  private static osEntry(
    profile: SandboxProfile,
    backend: string,
    real: boolean,
    platform: string,
    targetPlatform: string,
    binary: string,
    installHint: string,
  ): SandboxCapabilityEntry {
    if (platform !== targetPlatform) {
      return {
        profile,
        backend,
        real: false,
        basis: ReportTexts.sandboxCapability('osOtherPlatformBasis', {
          target: targetPlatform,
          platform,
        }),
        actionable: ReportTexts.sandboxCapability('osOtherPlatformActionable', {
          target: targetPlatform,
        }),
      };
    }
    if (!real) {
      return {
        profile,
        backend,
        real: false,
        basis: ReportTexts.sandboxCapability('osMissingBasis', { platform, binary }),
        actionable: installHint,
      };
    }
    return {
      profile,
      backend,
      real: true,
      basis: ReportTexts.sandboxCapability('osReadyBasis', { platform, binary }),
      actionable: '',
    };
  }

  /**
   * 纯文件系统命令存在性判定（不 spawn `which`：Windows 上没有 which，且探测不该引入子进程权限面）。
   *
   * @param command 命令名。
   * @param platform 平台名（决定是否尝试 `.exe`/`.cmd` 后缀）。
   * @param env 环境变量表（默认 `process.env`，读 PATH）。
   * @returns 命中时为 true。
   */
  private static commandOnPath(
    command: string,
    platform: string,
    env: Readonly<Record<string, string | undefined>> = KernelEnv.current(),
  ): boolean {
    const dirs = (env['PATH'] ?? '').split(delimiter).filter((dir) => dir !== '');
    const suffixes = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
    return dirs.some((dir) =>
      suffixes.some((suffix) => existsSync(join(dir, `${command}${suffix}`))),
    );
  }
}
