/**
 * 覆盖率收口（attestkern-400a / tool）：`ShellTestCommandRunner` 全分支。
 *
 * 沙箱/门禁/进程执行器全部内存替身（不 spawn）：
 *  - 沙箱不提供 `wrapCommand`（fail-closed）、门禁拒绝（带/不带文案）、沙箱裁决拒绝；
 *  - 正常执行（退出码/合并输出）、输出溢出（exitCode→null + truncated）；
 *  - 取消信号在准备前后各触发一次。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { SandboxPort } from '../../../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolGatePort } from '../../../../src/contracts/ports/runtime/toolGatePort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ShellProcessRunner } from '../../../../src/kernel/adapters/tool/shell/shellProcessRunner.ts';
import { ShellTestCommandRunner } from '../../../../src/kernel/adapters/tool/verify/shellTestCommandRunner.ts';

/** 可切换裁决的沙箱替身（`wrapCommand` 是自有属性，便于构造「未实现包装」形态）。 */
class FakeSandbox implements SandboxPort {
  public readonly name = 'attestkern-400a-sandbox';
  public wrapCommand?: (command: string, cwd: string) => string;
  public allowed = true;
  public reason: string | undefined;

  public constructor(hasWrap = true) {
    if (hasWrap) {
      this.wrapCommand = (command: string) => `wrapped ${command}`;
    }
  }

  public async check(): Promise<
    { readonly allowed: true } | { readonly allowed: false; readonly reason: string; readonly category: 'other' }
  > {
    if (this.allowed) return { allowed: true };
    return { allowed: false, reason: this.reason ?? 'sandbox-denied', category: 'other' };
  }
}

/** 门禁替身：按 needDeny 返回拒绝结果。 */
const gateOf = (denied: ToolResult | undefined): Pick<ToolGatePort, 'gate'> => ({
  gate: async () => denied,
});

/** 进程执行器替身：固定输出与退出码。 */
const runnerOf = (options: {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number | null;
  readonly overflowed?: boolean;
  readonly timedOut?: boolean;
  readonly onRun?: () => void;
}): Pick<ShellProcessRunner, 'run'> =>
  ({
    run: async () => {
      options.onRun?.();
      return {
        stdout: Buffer.from(options.stdout ?? '', 'utf8'),
        stderr: Buffer.from(options.stderr ?? '', 'utf8'),
        exitCode: options.exitCode ?? 0,
        overflowed: options.overflowed ?? false,
        timedOut: options.timedOut ?? false,
      };
    },
  }) as unknown as Pick<ShellProcessRunner, 'run'>;

describe('ShellTestCommandRunner：fail-closed 准备阶段', () => {
  test('沙箱不提供 wrapCommand：拒绝执行', async () => {
    const sandbox = new FakeSandbox(false);
    const runner = new ShellTestCommandRunner(sandbox, gateOf(undefined), runnerOf({}));
    await assert.rejects(() => runner.run('npm test', '.', 1_000, 1_024, 'sess'), /沙箱/u);
  });

  test('门禁拒绝（带文案 / 不带文案）', async () => {
    const sandbox = new FakeSandbox();
    const withMessage = new ShellTestCommandRunner(
      sandbox,
      gateOf({ callId: 'c1', ok: false, error: 'policy-denied' }),
      runnerOf({}),
    );
    await assert.rejects(() => withMessage.run('npm test', '.', 1_000, 1_024, 'sess'), /policy-denied/u);
    const withoutMessage = new ShellTestCommandRunner(
      sandbox,
      gateOf({ callId: 'c2', ok: false }),
      runnerOf({}),
    );
    await assert.rejects(() => withoutMessage.run('npm test', '.', 1_000, 1_024, 'sess'), /未获批准/u);
  });

  test('沙箱裁决拒绝：带拒绝原因', async () => {
    const sandbox = new FakeSandbox();
    sandbox.allowed = false;
    sandbox.reason = 'network-egress-denied';
    const runner = new ShellTestCommandRunner(sandbox, gateOf(undefined), runnerOf({}));
    await assert.rejects(() => runner.run('npm test', '.', 1_000, 1_024, 'sess'), /network-egress-denied/u);
  });

  test('取消信号在准备阶段生效', async () => {
    const controller = new AbortController();
    controller.abort();
    const runner = new ShellTestCommandRunner(new FakeSandbox(), gateOf(undefined), runnerOf({}));
    await assert.rejects(
      () => runner.run('npm test', '.', 1_000, 1_024, 'sess', controller.signal),
      /abort/iu,
    );
  });

  test('取消信号在执行后生效（结果不返回）', async () => {
    const controller = new AbortController();
    const runner = new ShellTestCommandRunner(
      new FakeSandbox(),
      gateOf(undefined),
      runnerOf({
        onRun: () => {
          controller.abort();
        },
      }),
    );
    await assert.rejects(
      () => runner.run('npm test', '.', 1_000, 1_024, 'sess', controller.signal),
      /abort/iu,
    );
  });
});

describe('ShellTestCommandRunner：执行结果归一化', () => {
  test('正常退出：stdout 与 stderr 加 `[stderr]` 分隔（与 shell 工具同源），退出码与超时透传', async () => {
    const runner = new ShellTestCommandRunner(
      new FakeSandbox(),
      gateOf(undefined),
      runnerOf({ stdout: 'out-', stderr: 'err', exitCode: 3, timedOut: true }),
    );
    const outcome = await runner.run('npm test', '.', 1_000, 1_024, 'sess', undefined, 'attempt-timeout');
    // 2026-12-12 CR R4/p19-4：不再无分隔拼接（stdout 末行会与 stderr 首行粘连）。
    assert.deepEqual(outcome, {
      attemptId: 'attempt-timeout',
      exitCode: 3,
      output: 'out-\n[stderr] err',
      timedOut: true,
      truncated: false,
    });
  });

  test('输出溢出：退出码置 null 且标记 truncated', async () => {
    const runner = new ShellTestCommandRunner(
      new FakeSandbox(),
      gateOf(undefined),
      runnerOf({ stdout: 'x', exitCode: 1, overflowed: true }),
    );
    const outcome = await runner.run('npm test', '.', 1_000, 8, 'sess');
    assert.equal(outcome.exitCode, null);
    assert.equal(outcome.truncated, true);
    assert.equal(outcome.output, 'x');
  });
});

describe('ShellTestCommandRunner：与主 shell 同源 + 子根隔离（R4/p19-4 / p19-2 / p22-5）', () => {
  test('环境白名单保留 NODE_OPTIONS；按 cwd rescope 并结束释放', async () => {
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = '--max-old-space-size=2048';
    try {
      const seenRoots: string[] = [];
      const released: string[] = [];
      const scoped: SandboxPort = {
        name: 'scoped',
        check: async () => ({ allowed: true }),
        wrapCommand: (command) => `wrapped ${command}`,
        releaseWrappedCommand: (command, cwd) => released.push(`${cwd}|${command}`),
      };
      const sandbox: SandboxPort = {
        name: 'parent',
        check: async () => ({ allowed: true }),
        wrapCommand: (command) => command,
        rescope: (workspaceRoot: string): SandboxPort => {
          seenRoots.push(workspaceRoot);
          return scoped;
        },
      };
      let env: NodeJS.ProcessEnv | undefined;
      const runner = new ShellTestCommandRunner(
        sandbox,
        gateOf(undefined),
        {
          run: async (_command: string, options: { readonly env: NodeJS.ProcessEnv }) => {
            env = options.env;
            return {
              stdout: Buffer.from('ok', 'utf8'),
              stderr: Buffer.alloc(0),
              exitCode: 0,
              overflowed: false,
              timedOut: false,
            };
          },
        } as unknown as Pick<ShellProcessRunner, 'run'>,
      );
      const cwd = '/ws/parent/.attestkern-worktrees/wt-1';
      const outcome = await runner.run('npm test', cwd, 1_000, 1_024, 'sess');
      assert.equal(outcome.output, 'ok');
      assert.deepEqual(seenRoots, [cwd], '自验证必须按调用期根重建沙箱（子代理隔离树）');
      assert.equal(env?.['NODE_OPTIONS'], '--max-old-space-size=2048', '宿主构建参数不得被整段丢弃');
      assert.deepEqual(released, [`${cwd}|npm test`], '命令结束必须释放包装临时工件');
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_OPTIONS;
      } else {
        process.env.NODE_OPTIONS = previous;
      }
    }
  });
});
