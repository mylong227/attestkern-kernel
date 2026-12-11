/**
 * 基于 `ShellProcessRunner` 的受控测试命令执行器（P3 自验证回环）。
 *
 * 复用既有 shell 执行能力（零新增依赖、零新进程语义）：把 `ShellRunOutcome` 的
 * `Buffer` 输出解码为文本，并只保留回环需要的三要素（退出码 / 输出 / 超时）。
 */
import { ShellProcessRunner } from '../shell/shellProcessRunner.ts';
import { KernelEnv } from '../../../config/kernelEnv.ts';
import type { SandboxPort } from '../../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { TestCommandRunner } from '../../../../contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../../contracts/ports/runtime/testRunOutcome.ts';
import type { ToolGatePort } from '../../../../contracts/ports/runtime/toolGatePort.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { Id } from '../../../util/id.ts';
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

/** 合并 stdout 与 stderr 的文本视图（截断标记由 runner 的 overflowed 语义承担）。 */
export class ShellTestCommandRunner implements TestCommandRunner {
  public constructor(
    private readonly sandbox: SandboxPort,
    private readonly gate: Pick<ToolGatePort, 'gate'>,
    private readonly runner: Pick<ShellProcessRunner, 'run'> = new ShellProcessRunner(),
  ) {}

  /**
   * 在受控预算内执行一条命令（stdout + stderr 合并为单一文本）。
   *
   * @param command 命令文本（调用方已完成来源校验）。
   * @param cwd 工作目录（仓库根）。
   * @param timeoutMs 超时（毫秒）。
   * @param maxOutputBytes 单路输出缓冲上限（字节）。
   * @returns 单次执行结果（退出码 / 合并文本 / 是否超时）。
   */
  public async run(
    command: string,
    cwd: string,
    timeoutMs: number,
    maxOutputBytes: number,
    sessionId: string,
    signal?: AbortSignal | undefined,
  ): Promise<TestRunOutcome> {
    const executable = await this.prepare(command, cwd, sessionId, signal);
    signal?.throwIfAborted();
    const outcome = await this.runner.run(executable, {
      cwd,
      env: KernelEnv.childProcess(),
      timeoutMs,
      maxBufferBytes: maxOutputBytes,
      signal,
    });
    signal?.throwIfAborted();
    const output = `${outcome.stdout.toString('utf8')}${outcome.stderr.toString('utf8')}`;
    return {
      exitCode: outcome.overflowed ? null : outcome.exitCode,
      output,
      timedOut: outcome.timedOut,
      truncated: outcome.overflowed,
    };
  }

  private async prepare(
    command: string,
    cwd: string,
    sessionId: string,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    signal?.throwIfAborted();
    if (this.sandbox.wrapCommand === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '自动验证需要能实际隔离命令的沙箱');
    }
    const denied = await this.gate.gate({
      id: Id.id('verify'),
      name: TOOL_NAMES.shell,
      arguments: { command },
    }, sessionId);
    if (denied !== undefined) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, denied.error ?? '验证命令未获批准');
    }
    const decision = await this.sandbox.check({ kind: 'command', target: command });
    if (!decision.allowed) {
      // `SandboxDecision` 是判别联合：`allowed:false` 必然携带 `reason`，无需兜底文案。
      throw new AttestError(ErrorCode.PERMISSION_DENIED, decision.reason);
    }
    return this.sandbox.wrapCommand(command, cwd);
  }
}
