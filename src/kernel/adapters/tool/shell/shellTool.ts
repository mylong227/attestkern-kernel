import type { EgressProxyEndpoint } from '../../../../contracts/ports/runtime/sandbox/egressProxyEndpoint.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { log } from '../../../util/api/logging.ts';
import { OutputDecoder } from '../../../util/api/output.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import { StackFrameParser } from '../verify/stackFrameParser.ts';
import { WorkspaceFileCoordinator } from '../fs/workspaceFileCoordinator.ts';
import type { BackgroundJobRegistry } from './backgroundJobRegistry.ts';
import { ShellChildEnv } from './shellChildEnv.ts';
import { ShellCommandPolicy } from './shellCommandPolicy.ts';
import { ShellOutputComposer } from './shellOutputComposer.ts';
import type { ShellRunOutcome } from './shellProcessRunner.ts';
import { ShellProcessRunner } from './shellProcessRunner.ts';
import { SHELL_DEFAULT_MAX_TIMEOUT_MS, SHELL_MIN_TIMEOUT_MS } from './shellTimeouts.ts';
import type { ShellToolOptions } from "./shellTool/shellToolOptions.ts";
export type { ShellToolOptions } from "./shellTool/shellToolOptions.ts";

/**
 * 内置 shell 工具：在工作区内执行命令。
 *
 * A3 之后的**工具层纵深**（不再只是「上层有门禁、本层零纵深」）：
 * 1. 结构化解析：命令被解析为段/程序/重定向/命令替换（`ShellCommandParser`），不可判定即 fail-closed；
 * 2. 策略裁决：`ShellCommandPolicy` 按 deny/allow 名单与命令替换开关判定，默认 audit（记录不阻断）；
 * 3. 显式执行：`ShellProcessRunner` 用 `spawn` 回传**真实退出码/信号/超时/截断**状态。
 *
 * 安全边界（勿再夸大为「沙箱内执行」）：
 * - 命令固定以 `context.workspaceRoot` 为工作目录执行，避免继承进程 cwd 跑到工作区外；
 * - 审批与 OS 沙箱裁决由上层 `ToolGate`（`stepRunner.gate`）统一负责，本工具的裁决**不替代**它；
 * - 执行形态仍是 shell 解释器 + 命令文本（管道/重定向是本工具的对外契约）；
 * - **超时可按次申请但有上限**：默认 30s，模型可用 `timeout_ms` 为构建/测试类长命令申请更多预算，
 *   由 `maxTimeoutMs`（默认 10 分钟）封顶——既解掉原「30s 硬顶且不可覆盖」对 `tsc`/全量测试的封杀，
 *   又保留单次调用的最坏耗时上界；
 * - **失败可定位**（P1-⑩）：非零退出时从输出抽堆栈帧，把 `文件:行` 作为位置候选附在错误文案后；
 * - **可转后台**（P2-⑫）：`background=true` 交给 `BackgroundJobRegistry`，用 `shell_job` 取输出；
 * - **读缓存锚点同步**（2026-12-11）：命令**实际派发**后推进 `WorkspaceFileCoordinator.generation`
 *   —— `toolCache` 开启时 `read_file → shell 覆写 → read_file` 不会命中旧值（详见
 *   `WorkspaceFileCoordinator.invalidateReadCache` 的失效口径）；
 * - 若 `workspaceRoot` 为空（调用方未注入），退回进程 cwd 并告警——已知宽松路径，
 *   收紧它属行为变更，需调用方显式确认后再开启。
 */
export class ShellTool {
  /** 单次调用允许的最小超时（毫秒）：低于此值等同于立即超时，没有意义（与交互式同族共用一口径）。 */
  public static readonly MIN_TIMEOUT_MS = SHELL_MIN_TIMEOUT_MS;

  /** 单次调用允许的最大超时（毫秒）：默认 10 分钟。 */
  public static readonly DEFAULT_MAX_TIMEOUT_MS = SHELL_DEFAULT_MAX_TIMEOUT_MS;

  /** 失败摘要中最多回灌的位置候选条数（P1-⑩，防刷屏）。 */
  private static readonly MAX_FRAME_HINTS = 5;

  /** 运行时依赖（执行器/解码器/公平闸门合并为一个字段，避免类成员膨胀）。 */
  private readonly runtime: {
    /** 子进程输出解码器（处理 GBK/UTF-8 等编码容错）。 */
    readonly decoder: OutputDecoder;
    /** 子进程执行器（spawn 显式 argv；可经选项注入替身）。 */
    readonly runner: Pick<ShellProcessRunner, 'run'>;
    /** 会话公平并发闸门（未注入时命令立即执行）。 */
    readonly governor: ShellToolOptions['governor'];
  };
  /** 工具层命令策略。 */
  private readonly policy: ShellCommandPolicy;
  /** 单条命令默认超时（毫秒）。 */
  private readonly timeoutMs: number;
  /** 单条命令超时上限（毫秒），约束调用方按次覆盖值。 */
  private readonly maxTimeoutMs: number;
  /** stdout/stderr 各路上限（字节）。 */
  private readonly maxBufferBytes: number;
  /** 命令文本长度上限（字符）。 */
  private readonly maxCommandLength: number;
  /** 可选命令裁决器：返回错误说明即拒绝执行（未配置则不额外裁决）。 */
  private readonly guard: ShellToolOptions['guard'];
  /** 后台作业注册表（未注入时 `background=true` 明确失败）。 */
  private readonly jobs: BackgroundJobRegistry | undefined;
  /**
   * 内容账本（S1 陈旧读保护，可选）：命令执行后把「文本里提及的已记账文件」失效。
   *
   * 存在理由（2026-09-26 审计 A6）：账本原先只在 read_file 与三个 fs 写工具之间闭环，
   * **完全不知道 shell 的改动** —— `read_file(a)` → `shell: echo x > a` → `write_file(a)`
   * 的第三步会拿着陈旧指纹把 shell 的改动静默抹掉。这里只做**保守失效**（宁可少拦不可误拦）。
   */
  private readonly ledger: ShellToolOptions['ledger'];
  /** OS 沙箱命令包装（未注入时为空，命令按原样执行）。 */
  private readonly commandWrapper: ShellToolOptions['commandWrapper'];
  /** wrapper 临时工件的释放入口（命令结束后调用；与 wrapper 成对注入）。 */
  private readonly commandWrapperRelease: ShellToolOptions['commandWrapperRelease'];
  /** R2 出口代理端口（<=0/缺省 = 不注入代理环境，行为不变）。 */
  private readonly egressProxyPort: number | (() => number | EgressProxyEndpoint);

  /**
   * @param options shell 工具选项（超时/缓冲/长度上限、可选裁决器、策略与后台作业注册表，全有默认）。
   */
  public constructor(options: ShellToolOptions = {}) {
    this.runtime = {
      decoder: new OutputDecoder(),
      runner: options.runner ?? new ShellProcessRunner(undefined, options.jobs?.consolePolicy),
      governor: options.governor,
    };
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxTimeoutMs = Math.max(
      ShellTool.MIN_TIMEOUT_MS,
      options.maxTimeoutMs ?? ShellTool.DEFAULT_MAX_TIMEOUT_MS,
    );
    this.maxBufferBytes = options.maxBufferBytes ?? 1024 * 1024;
    this.maxCommandLength = options.maxCommandLength ?? 8192;
    this.guard = options.guard;
    this.policy = options.policy ?? new ShellCommandPolicy();
    this.jobs = options.jobs;
    this.ledger = options.ledger;
    this.commandWrapper = options.commandWrapper;
    this.commandWrapperRelease = options.commandWrapperRelease;
    this.egressProxyPort = options.egressProxyPort ?? 0;
  }

  /**
   * 子进程环境：白名单继承 + R2 proxy 档注入（egressProxyPort>0 时）。
   * @param overrides 调用侧附加环境（ToolContext.environment 等）。
   * @returns 组合后的环境副本。
   */
  private childEnv(overrides?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
    const base = ShellChildEnv.withEgressProxy(ShellChildEnv.clean(), this.egressProxyPort);
    return { ...base, ...overrides };
  }

  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.shell,
    description: ToolTexts.description(TOOL_NAMES.shell),
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.shell, 'command') },
        timeout_ms: {
          type: 'number',
          description:
            ToolTexts.parameter(TOOL_NAMES.shell, 'timeout_ms'),
        },
        background: {
          type: 'boolean',
          description:
            ToolTexts.parameter(TOOL_NAMES.shell, 'background'),
        },
        tty: {
          type: 'boolean',
          description:
            ToolTexts.parameter(TOOL_NAMES.shell, 'tty'),
        },
      },
      required: ['command'],
    },
  };

  /**
   * 执行命令（先过会话公平闸门；未注入闸门时直接执行）。
   *
   * @param call 工具调用（实参须含 command 字符串，可选 timeout_ms）。
   * @param context 工具上下文（workspaceRoot、sessionId 等）。
   * @returns 执行结果；闸门拒绝（排队满/取消）也转成失败结果，不向调用方抛错。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    if (this.runtime.governor === undefined) {
      return this.execute(call, context);
    }
    try {
      return await this.runtime.governor.run(context.sessionId, () => this.execute(call, context), {
        ...(context.signal !== undefined ? { signal: context.signal } : {}),
      });
    } catch (error) {
      return this.failure(call.id, error);
    }
  }

  /**
   * 命令校验、裁决与真实执行的实体（`handle` 只负责闸门与失败兜底）。
   *
   * @param call 工具调用。
   * @param context 工具上下文。
   * @returns 执行结果：成功附 stdout/stderr 组合输出；校验失败、被裁决、超时、输出超限或
   *   命令非零退出时失败（非零退出与超时会**保留已产生的输出**，便于模型自行纠错）。
   */
  private async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const command = String(call.arguments['command'] ?? '').trim();
    if (command === '') {
      return this.failure(call.id, `命令为空`);
    }
    if (command.length > this.maxCommandLength) {
      return this.failure(call.id, `命令过长（${String(command.length)} > ${String(this.maxCommandLength)} 字符）`);
    }

    const denied = this.policy.decide(command);
    if (denied !== undefined) {
      return this.failure(call.id, denied);
    }

    const denial = this.guard?.(command, context);
    if (denial !== undefined) {
      return this.failure(call.id, denial);
    }

    const cwd = context.workspaceRoot !== '' ? context.workspaceRoot : undefined;
    if (cwd === undefined) {
      log.warn('shell.noWorkspaceRoot', {
        sessionId: context.sessionId,
        hint: `未注入 workspaceRoot，命令将继承进程工作目录`,
      });
    }

    const wrapperCwd = cwd ?? process.cwd();
    const executable = this.commandWrapper?.(command, wrapperCwd) ?? command;
    const release = (): void => {
      this.commandWrapperRelease?.(executable);
    };

    if (call.arguments['background'] === true) {
      // 后台命令同样可能改文件（`npm install` / 代码生成器）；账本一并失效，
      // 否则紧接着的 write_file 会把它的改动静默抹掉（见 `ledger` 字段注释）。
      this.invalidateLedger(command, context.workspaceRoot);
      const started = this.startBackground(
        call.id,
        executable,
        context.workspaceRoot,
        context.sessionId,
        context.environment,
      );
      // M56 读缓存：命令已实际派发（后台立即返回）⇒ 工作区可能从此被改，推进失效锚点。
      // 启动失败（未注入注册表 / spawn 抛错）没有副作用，不推进（临时工件也就地释放）。
      if (started.ok) {
        WorkspaceFileCoordinator.invalidateReadCacheOf(context.workspaceRoot);
      } else {
        release();
      }
      return started;
    }

    const usePty = call.arguments['tty'] === true;
    try {
      const timeoutMs = this.effectiveTimeout(call.arguments['timeout_ms']);
      const outcome = await this.runtime.runner.run(executable, {
        cwd,
        env: this.childEnv(context.environment),
        timeoutMs,
        maxBufferBytes: this.maxBufferBytes,
        pty: usePty,
        // 会话取消信号（审计 §1.7）：此前**完全没被消费** ⇒ 取消后命令仍跑到自己的超时
        // （最长 10 分钟）且只杀直接子进程。透传后由执行器终止整棵树并回 `aborted`。
        signal: context.signal,
      });
      // M56 读缓存（2026-12-11 修「shell 写盘后读缓存仍返回旧值」）：命令已经真实执行，
      // 无论退出码/超时/取消都可能已改盘（shell 是黑盒，无法枚举目标文件）⇒ 推进代次。
      // 顺序在 `toResult` 之前：失败结果同样要如实反映「工作区可能已变」。
      WorkspaceFileCoordinator.invalidateReadCacheOf(context.workspaceRoot);
      this.invalidateLedger(command, context.workspaceRoot);
      return this.toResult(call.id, outcome, timeoutMs);
    } catch (error) {
      return this.failure(call.id, error);
    } finally {
      // 命令结束即释放沙箱临时工件（2026-12-12 CR R4/p22-5）；未接 wrapper 时 no-op。
      release();
    }
  }

  /**
   * 把命令文本里提及的已记账文件失效（A6：账本原先对 shell 改动完全不可见）。
   *
   * 取舍写明白：失效只让后续写入**不再被陈旧读守卫拦**（等价于改造前行为），
   * 而代价是「同一条命令顺带改的别的文件」也不会被拦 —— 这是刻意的：**宁可少拦，不可误拦**，
   * 因为误拦会直接挡住正常编码流程，而漏拦最多退回到改造前的保护水位。
   * @param command 已执行的命令文本。
   * @param workspaceRoot 工作区根（用于把相对路径与记账键对上）。
   * @returns 无返回值。
   */
  private invalidateLedger(command: string, workspaceRoot: string): void {
    if (this.ledger === undefined || workspaceRoot === '') {
      return;
    }
    try {
      this.ledger.forgetMentionedIn(command, workspaceRoot);
    } catch {
      // 账本失效失败不影响命令结果（陈旧读保护是增强，不是主链路）。
    }
  }

  /**
   * 启动后台作业（P2-⑫）。
   *
   * 与前台路径的关系：**同样的策略裁决与裁决器已在上游执行过**（见 {@link handle} 的顺序），
   * 这里只负责把命令交给注册表并回报作业 id——不在后台路径上另做一套裁决，避免出现
   * 「前台拦、后台放」的旁路。
   *
   * @param callId 工具调用 ID。
   * @param command 已通过校验与裁决的命令文本。
   * @param workspaceRoot 本次调用的工作区根（子代理与父会话可不同，必须按会话透传）。
   * @param sessionId 本次调用的会话 id（作业归属；跨会话不可见/不可杀，2026-12-12 CR R4/p19-1）。
   * @param environment 额外的环境变量覆盖。
   * @returns ok:true 并附作业 id 与取输出的用法；未注入注册表时 ok:false（不静默退化为前台）。
   */
  private startBackground(
    callId: string,
    command: string,
    workspaceRoot: string,
    sessionId: string,
    environment?: Readonly<Record<string, string>>,
  ): ToolResult {
    if (this.jobs === undefined) {
      return this.failure(callId, `后台执行未启用（组合根未注入 BackgroundJobRegistry）`);
    }
    try {
      const job = this.jobs.start(command, this.childEnv(environment), {
        cwd: workspaceRoot,
        sessionId,
      });
      // 作业结束（exit/error）时释放沙箱临时工件；注册表保证回调只跑一次。
      this.jobs.attachRelease(job.id, () => this.commandWrapperRelease?.(command));
      return {
        callId,
        ok: true,
        output:
          `已在后台启动：${String(job.id)}（pid ${String(job.pid === undefined ? '?' : String(job.pid))}）。\n` +
          `用 shell_job {action:"output", id:"${String(job.id)}"} 取输出，{action:"status"} 看是否结束，` +
          `{action:"kill"} 终止。日志：${String(job.logFile)}`,
      };
    } catch (error) {
      return this.failure(callId, error);
    }
  }

  /**
   * 解析本次调用的生效超时：显式 `timeout_ms` 优先，钳制到 `[MIN_TIMEOUT_MS, maxTimeoutMs]`。
   *
   * 非法值（非数字 / NaN / Infinity）一律回落默认超时——绝不把 NaN 透给定时器
   * （`setTimeout(NaN)` 会退化成 1ms，表现为「命令立刻超时」，极难归因）。
   *
   * @param requested 调用方请求的毫秒数（未知类型）。
   * @returns 生效超时毫秒数。
   */
  private effectiveTimeout(requested: unknown): number {
    if (typeof requested !== 'number' || !Number.isFinite(requested)) {
      return this.timeoutMs;
    }
    return Math.min(Math.max(Math.floor(requested), ShellTool.MIN_TIMEOUT_MS), this.maxTimeoutMs);
  }

  /**
   * 把执行结果映射为工具结果：状态优先级 **取消 > 超时 > 截断 > 退出码**。
   *
   * 取消排在最前：会话已取消时，即便子进程恰好以别的形态结束，对模型最有用的事实也是「这条命令被取消了」。
   * @param callId 工具调用 ID。
   * @param outcome 子进程执行结果。
   * @param timeoutMs 本次调用生效的超时（用于超时文案，避免报默认值误导）。
   * @returns 工具结果（取消/非零退出/超时都会保留已产生的输出）。
   */
  private toResult(callId: string, outcome: ShellRunOutcome, timeoutMs: number): ToolResult {
    let output = this.composeOutput(
      this.runtime.decoder.decode(outcome.stdout),
      this.runtime.decoder.decode(outcome.stderr),
    );
    if (outcome.consoleFallback === true) {
      // 诚实上报（2026-10-07）：命令**实际启动了两次**——首次带 CREATE_NO_WINDOW 的启动在受限
      // 令牌沙箱里死在 DLL 初始化（连用户代码都没进），故不可能产生副作用；这里把事实说出来，
      // 而不是让调用方以为它只跑了一次。
      log.warn('shell.consoleFallback', {
        reason:
          `CREATE_NO_WINDOW 子进程在受限令牌下 DLL 初始化失败（0xC0000142），已改用继承控制台启动`,
      });
      output = `${String(output)}\n[attestkern] 首次启动在 DLL 初始化阶段失败（0xC0000142），已改用继承控制台的方式重新执行`;
    }
    if (outcome.aborted) {
      return this.exitFailure(callId, `命令被会话取消（已终止整棵进程树）`, output);
    }
    if (outcome.timedOut) {
      return this.exitFailure(callId, `命令超时（${String(timeoutMs)}ms）`, output);
    }
    if (outcome.overflowed) {
      return this.exitFailure(
        callId,
        `输出超出上限（${String(this.maxBufferBytes)} 字节），已终止命令`,
        output,
      );
    }
    if (outcome.signal !== null && outcome.exitCode === null) {
      return this.exitFailure(callId, `命令被信号终止：${String(outcome.signal)}`, output);
    }
    if (outcome.exitCode !== 0) {
      return this.exitFailure(
        callId,
        `命令退出码 ${String(outcome.exitCode ?? 'unknown')}`,
        output,
        outcome.exitCode ?? undefined,
      );
    }
    return { callId, ok: true, output };
  }

  /** 组装 stdout/stderr 输出。
   * @param stdout 解码后的标准输出。
   * @param stderr 解码后的标准错误。
   * @returns 组合文本：stdout 在前，stderr 以 `[stderr]` 前缀追加。
   */
  private composeOutput(stdout: string, stderr: string): string {
    return ShellOutputComposer.compose(stdout, stderr);
  }

  /** 构造失败结果（仅错误文案，无输出）。
   * @param callId 工具调用 ID。
   * @param error 抛出的错误（Error 或任意值）。
   * @returns ok=false 的工具结果（错误消息已提取）。
   */
  private failure(callId: string, error: unknown): ToolResult {
    const detail = ErrorMessage.of(error);
    return { callId, ok: false, error: detail };
  }

  /**
   * 构造带输出的失败结果（非零退出/超时/截断路径，保留已产生输出供模型纠错）。
   *
   * P1-⑩：命令失败时从输出里抽堆栈帧，把 `文件:行` 作为**位置候选**附在错误文案后——
   * 模型不必再从 `npm ERR!`/`Traceback`/`panicked at` 的噪声里反推该改哪个文件的哪一行。
   * 无堆栈帧（或全是 `node_modules`/`node:internal` 噪声）时不附，避免制造假信号。
   *
   * @param callId 工具调用 ID。
   * @param message 失败说明。
   * @param output 已产生的组合输出。
   * @param exitCode 子进程的真实退出码（仅「命令执行完」时给；超时/信号/启动失败不给）。
   * @returns ok=false 的工具结果（有输出时一并带上）。
   */
  private exitFailure(
    callId: string,
    message: string,
    output: string,
    exitCode?: number,
  ): ToolResult {
    const hint = this.frameHint(output);
    const error = hint === '' ? message : `${message}\n${hint}`;
    return exitCode === undefined
      ? output === ''
        ? { callId, ok: false, error }
        : { callId, ok: false, error, output }
      : output === ''
        ? { callId, ok: false, error, exitCode }
        : { callId, ok: false, error, output, exitCode };
  }

  /**
   * 从命令输出解析位置候选（`文件:行`）。
   *
   * @param output 命令的组合输出（可能为空）。
   * @returns `位置候选（文件:行）：a:1、b:2` 形式的单行文本；无候选时返回空串。
   */
  private frameHint(output: string): string {
    if (output === '') {
      return '';
    }
    const locations = StackFrameParser.locate(output, ShellTool.MAX_FRAME_HINTS);
    return locations.length === 0 ? '' : `位置候选（文件:行）：${String(locations.join(`、`))}`;
  }
}
