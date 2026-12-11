/**
 * `scripts/sandboxCanary.mjs` 的类型声明（tests 参与类型检查后，测试文件对它的
 * import 需要显式声明；实现保持 .mjs 以便 npm scripts 直接运行，并支持注入假 runner）。
 */

/** 可用性探测结果。 */
export interface SandboxCanaryAvailability {
  /** 平台受支持且 docker 可用时为 true。 */
  readonly ok: boolean;
  /** 可读原因（不可用时进 SKIP 文案）。 */
  readonly reason: string;
}

/** 宿主执行器上下文。 */
export interface SandboxCanaryRunContext {
  /** 宿主平台名。 */
  readonly platform: string;
  /** 子进程环境（真实模式含宿主 canary token）。 */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 宿主标记文件路径（容器不可见）。 */
  readonly markerPath: string;
  /** 探针类别（stdout-and-marker / odd-quote）。 */
  readonly kind: string;
}

/** 宿主执行结果（与 spawnSync 同口径）。 */
export interface SandboxCanaryResult {
  /** 退出码；超时/信号时为 null。 */
  readonly status: number | null;
  /** 终止信号。 */
  readonly signal: string | null;
  /** 捕获的 stdout。 */
  readonly stdout: string;
  /** 捕获的 stderr。 */
  readonly stderr: string;
  /** spawn 失败时的错误。 */
  readonly error: Error | undefined;
}

/** 单条逃逸探针。 */
export interface SandboxCanaryProbe {
  /** 探针类别。 */
  readonly kind: string;
  /** 交给 ContainerSandbox.wrapCommand 的原始载荷。 */
  readonly command: string;
}

/** 构造注入项（全部可选）。 */
export interface SandboxCanaryOptions {
  /** 宿主执行器（测试注入假实现）。 */
  readonly runner?:
    | ((wrapped: string, context: SandboxCanaryRunContext) => SandboxCanaryResult)
    | undefined;
  /** 可用性探测（测试注入假实现）。 */
  readonly probe?: ((platform: string) => SandboxCanaryAvailability) | undefined;
  /** windows-native 可用性探测（测试注入假实现）。 */
  readonly probeWindowsNative?: ((platform: string) => SandboxCanaryAvailability) | undefined;
  /** 环境变量源。 */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** 平台名（缺省 `process.platform`）。 */
  readonly platform?: string | undefined;
  /** 输出函数。 */
  readonly log?: ((line: string) => void) | undefined;
}

/** 沙箱 canary。 */
export declare class SandboxCanary {
  /** 宿主侧 canary 标记。 */
  static readonly CANARY_MARKER: string;
  /** `docker version` 探测超时（毫秒）。 */
  static readonly PROBE_TIMEOUT_MS: number;
  /** @param options 构造注入项。 */
  public constructor(options?: SandboxCanaryOptions);
  /** 探测平台与 docker 可用性。 */
  public static probeDocker(platform?: string): SandboxCanaryAvailability;
  /** 探测 win32 + attestkern-cli 可用性。 */
  public static probeWindowsNative(platform?: string): SandboxCanaryAvailability;
  /** 缺省宿主执行器。 */
  public static runHostCommand(
    wrapped: string,
    context: SandboxCanaryRunContext,
  ): SandboxCanaryResult;
  /** CLI 入口。 */
  public run(argv?: readonly string[]): number;
  /** 不可用出口。 */
  public skip(reason: string): number;
  /** 结构性自检。 */
  public runSelfTest(): number;
  /** 真实容器探针。 */
  public runReal(): number;
  /** windows-native 结构性自检。 */
  public runWindowsNativeSelfTest(): number;
  /** windows-native 真实写隔离探针。 */
  public runWindowsNativeReal(): number;
  /** 构造历史逃逸载荷。 */
  public probePayloads(markerPath?: string): SandboxCanaryProbe[];
  /** 宿主 shell 的 token 展开表达式。 */
  public tokenExpression(): string;
  /** 单条包装文本的结构性判定。 */
  public selfTestProblem(payload: string, wrapped: string): string | undefined;
  /** 判断字符出现偶数次。 */
  public static isQuoteEven(text: string, char: string): boolean;
  /** 判断 docker 是否真的启动了容器。 */
  public static containerRan(result: SandboxCanaryResult): boolean;
  /** 判断 attestkern-cli 是否真的启动（9009/126/127 视为未启动）。 */
  public static windowsNativeRan(result: SandboxCanaryResult): boolean;
  /** POSIX 单引号转义。 */
  public escapePosixSingleQuote(value: string): string;
  /** 未知错误转消息。 */
  public static messageOf(error: unknown): string;
  /** 是否被直接执行。 */
  public static isMain(): boolean;
}
