/**
 * 基于 `ShellProcessRunner` 的受控测试命令执行器（P3 自验证回环）。
 *
 * 复用既有 shell 执行能力（零新增依赖、零新进程语义）：把 `ShellRunOutcome` 的
 * `Buffer` 输出解码为文本，并只保留回环需要的三要素（退出码 / 输出 / 超时）。
 *
 * 2026-12-12 CR R4/p19-4：与主 shell 执行同源——
 *  - 子进程环境走 `ShellChildEnv.clean()`（白名单 + 过滤后的 `NODE_OPTIONS`），不再整段丢弃宿主构建参数；
 *  - 输出用 `OutputDecoder`（GBK 容错）逐路解码，并经 `ShellOutputComposer` 加 `[stderr]` 分隔。
 * 2026-12-12 CR R4/p19-2：测试命令的 cwd 由调用期 ctx 根给出；沙箱先 `rescope(cwd)` 再包装，
 * 子代理隔离树里的自验证不会跑到父根。
 * 2026-12-12 CR R4/p22-5：包装产生的临时工件在命令结束后释放。
 */
import { ShellProcessRunner } from '../shell/shellProcessRunner.ts';
import { ShellChildEnv } from '../shell/shellChildEnv.ts';
import { ShellOutputComposer } from '../shell/shellOutputComposer.ts';
import { OutputDecoder } from '../shell/outputDecoder.ts';
import type { SandboxPort } from '../../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { TestCommandRunner } from '../../../../contracts/ports/runtime/testCommandRunner.ts';
import type { VerificationDispatch } from '../../../../contracts/ports/runtime/verificationDispatch.ts';
import type { TestRunOutcome } from '../../../../contracts/ports/runtime/testRunOutcome.ts';
import type { VerificationReporter } from '../../../../contracts/ports/runtime/verificationReporter.ts';
import { TestEvidenceVerdict } from './testEvidenceVerdict.ts';
import type { ToolGatePort } from '../../../../contracts/ports/runtime/toolGatePort.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { Id } from '../../../util/api/identifiers.ts';
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

/** 合并 stdout 与 stderr 的文本视图（截断标记由 runner 的 overflowed 语义承担）。 */
export class ShellTestCommandRunner implements TestCommandRunner {
  /** 子进程输出解码器（与 shell 工具同一份 GBK/UTF-8 容错口径）。 */
  private readonly decoder = new OutputDecoder();
  private readonly runner: Pick<ShellProcessRunner, 'run'>;
  private readonly reporter: VerificationReporter | undefined;

  public constructor(
    private readonly sandbox: SandboxPort,
    private readonly gate: Pick<ToolGatePort, 'gate'>,
    source?: Pick<ShellProcessRunner, 'run'> | { readonly reporter: VerificationReporter | undefined },
  ) {
    this.reporter = source && 'reporter' in source ? source.reporter : undefined;
    this.runner = source && !('reporter' in source) ? source : new ShellProcessRunner();
  }

  /**
   * 在受控预算内执行一条命令（stdout + stderr 合并为单一文本）。
   *
   * @param command 命令文本（调用方已完成来源校验）。
   * @param cwd 工作目录（运行期根：主会话仓库根，子代理为隔离工作树）。
   * @param timeoutMs 超时（毫秒）。
   * @param maxOutputBytes 单路输出缓冲上限（字节）。
   * @param sessionId 触发验证的会话 id（门禁授权归属）。
   * @param signal 取消信号（可选）。
   * @returns 单次执行结果（退出码 / 合并文本 / 是否超时）。
   */
  public async run(
    command: string,
    cwd: string,
    timeoutMs: number,
    maxOutputBytes: number,
    sessionId: string,
    signal?: AbortSignal | undefined,
    attemptId = Id.id('test'),
    dispatch?: VerificationDispatch,
  ): Promise<TestRunOutcome> {
    // 按调用期根重建沙箱：自验证的 cwd 可能是子代理隔离树，不能沿用父根边界。
    const sandbox = this.sandbox.rescope?.(cwd) ?? this.sandbox;
    const executable = await this.prepare(sandbox, command, cwd, sessionId, signal, dispatch);
    let evidence: ReturnType<VerificationReporter['begin']>;
    try {
      signal?.throwIfAborted();
      evidence = this.reporter?.begin({
        attemptId, sessionId, workspaceRoot: cwd, commandId: TestEvidenceVerdict.commandId(command),
      });
      signal?.throwIfAborted();
      sandbox.assertDispatch?.(cwd);
      const outcome = await this.runner.run(executable, {
        cwd,
        assertDispatch: () => {
          signal?.throwIfAborted();
          sandbox.assertDispatch?.(cwd);
        },
        env: ShellChildEnv.clean(),
        timeoutMs,
        maxBufferBytes: maxOutputBytes,
        signal,
      });
      signal?.throwIfAborted();
      const output = ShellOutputComposer.compose(
        this.decoder.decode(outcome.stdout),
        this.decoder.decode(outcome.stderr),
      );
      const confirmed = !outcome.timedOut && !outcome.overflowed && outcome.exitCode === 0
        ? evidence?.read() : undefined;
      return {
        attemptId,
        ...(confirmed === undefined ? {} : {
          confirmedTests: {
            total: confirmed.total, passed: confirmed.passed, failed: confirmed.failed,
            ...(confirmed.coveredPaths ? { coveredPaths: [...confirmed.coveredPaths] } : {}),
          },
        }),
        exitCode: outcome.overflowed ? null : outcome.exitCode,
        output,
        timedOut: outcome.timedOut,
        truncated: outcome.overflowed,
      };
    } finally {
      // 命令结束即释放包装产生的临时工件（未实现该通道的后端 no-op）。
      try {
        evidence?.close();
      } finally {
        sandbox.releaseWrappedCommand?.(command, cwd);
      }
    }
  }

  /**
   * 门禁 + 沙箱裁决 + 命令包装（准备阶段；任何一步不通过都 fail-closed）。
   * @param sandbox 本次调用的沙箱实例（已按 cwd 重建）。
   * @param command 命令文本。
   * @param cwd 工作目录。
   * @param sessionId 会话 id。
   * @param signal 取消信号。
   * @returns 包装后的可执行命令文本。
   */
  private async prepare(
    sandbox: SandboxPort,
    command: string,
    cwd: string,
    sessionId: string,
    signal: AbortSignal | undefined,
    dispatch?: VerificationDispatch,
  ): Promise<string> {
    signal?.throwIfAborted();
    if (sandbox.wrapCommand === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '自动验证需要能实际隔离命令的沙箱');
    }
    const denied = await this.gate.gate({
      id: Id.id('verify'),
      name: TOOL_NAMES.shell,
      arguments: { command, ...(dispatch && { directory: dispatch.directory, planId: dispatch.planId }) },
    }, sessionId);
    if (denied !== undefined) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, denied.error ?? '验证命令未获批准');
    }
    const decision = await sandbox.check({ kind: 'command', target: command });
    if (!decision.allowed) {
      // `SandboxDecision` 是判别联合：`allowed:false` 必然携带 `reason`，无需兜底文案。
      throw new AttestError(ErrorCode.PERMISSION_DENIED, decision.reason);
    }
    await dispatch?.assertCurrent();
    signal?.throwIfAborted();
    return sandbox.wrapCommand(command, cwd);
  }
}
