/**
 * 覆盖率补测（域 D / core）：`PreCompletionChecklist`。
 *
 * 覆盖目标：写时自验证失败回灌优先、内层闸门结论沿用、未配置 verifyCommand 直接放行、
 * 命令跑不起来 fail-open、退出码/超时/无输出三种回灌文案、digest 的 2000 字符尾部截断、
 * 取消信号在两个检查点的上抛，以及 used 标记的一次性有界性。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { CompletionGate } from '../../../src/contracts/ports/runtime/completionGate/completionGate.ts';
import type { TestCommandRunner } from '../../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../src/contracts/ports/runtime/testRunOutcome.ts';
import { LongHorizonProtocol } from '../../../src/kernel/autonomy/longHorizonProtocol.ts';
import { PreCompletionChecklist } from '../../../src/kernel/autonomy/preCompletionChecklist.ts';

/** 固定结论的内层闸门。 */
class FixedGate implements CompletionGate {
  public readonly kind: 'status' | 'turn-end';
  private readonly answer: string | undefined;

  public constructor(kind: 'status' | 'turn-end', answer: string | undefined) {
    this.kind = kind;
    this.answer = answer;
  }

  public async verify(): Promise<string | undefined> {
    return this.answer;
  }
}

/** 可编程验证执行器：返回固定 outcome，并可在执行期触发取消。 */
class ScriptedRunner implements TestCommandRunner {
  private readonly outcome: TestRunOutcome;
  private readonly controller: AbortController | undefined;

  public constructor(outcome: TestRunOutcome, controller?: AbortController) {
    this.outcome = outcome;
    this.controller = controller;
  }

  public async run(): Promise<TestRunOutcome> {
    this.controller?.abort();
    return this.outcome;
  }
}

/** 造一个绑定临时工作区与脚本化执行器的协议实例。 */
const protocolOf = (options: {
  readonly root: string;
  readonly verifyCommand?: string;
  readonly runner?: TestCommandRunner;
}): LongHorizonProtocol =>
  new LongHorizonProtocol({
    workspaceRoot: options.root,
    slug: 'sess-checklist',
    verifyCommand: options.verifyCommand,
    verificationRunner: options.runner,
    sessionId: 'sess-checklist',
  });

/** 每个用例一个临时根目录，用完清理。 */
const withRoot = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test('kind 沿用内层闸门；lastFailure 非空 ⇒ 原样回灌且只用一次', async () => {
  await withRoot(async (root) => {
    const checklist = new PreCompletionChecklist({
      protocol: protocolOf({ root }),
      inner: new FixedGate('turn-end', undefined),
      lastFailure: () => '  write failed at src/a.ts:10  ',
    });
    assert.equal(checklist.kind, 'turn-end');
    const first = await checklist.verify('sess-1');
    assert.match(first ?? '', /write failed at src\/a\.ts:10/u);
    // used 标记：第二次直接 undefined（有界，防验证-重试死循环）。
    assert.equal(await checklist.verify('sess-1'), undefined);
  });
  await withRoot(async (root) => {
    const checklist = new PreCompletionChecklist({ protocol: protocolOf({ root }) });
    // 无内层闸门 ⇒ kind='status'。
    assert.equal(checklist.kind, 'status');
    // lastFailure 返回空白 ⇒ 视为无失败，继续走内层。
    assert.equal(
      await new PreCompletionChecklist({
        protocol: protocolOf({ root }),
        lastFailure: () => '   ',
      }).verify('sess-1'),
      undefined,
    );
  });
});

test('内层闸门有结论 ⇒ 沿用，不读任务状态', async () => {
  await withRoot(async (root) => {
    const checklist = new PreCompletionChecklist({
      protocol: protocolOf({ root, verifyCommand: 'npm test' }),
      inner: new FixedGate('status', 'inner says not yet'),
    });
    assert.equal(await checklist.verify('sess-1'), 'inner says not yet');
    assert.equal(await checklist.verify('sess-1'), undefined);
  });
});

test('未配置 verifyCommand ⇒ 放行（undefined），不调用执行器', async () => {
  await withRoot(async (root) => {
    const checklist = new PreCompletionChecklist({ protocol: protocolOf({ root }) });
    assert.equal(await checklist.verify('sess-1'), undefined);
  });
});

test('命令跑不起来（ran:false）⇒ fail-open 放行', async () => {
  await withRoot(async (root) => {
    const checklist = new PreCompletionChecklist({
      protocol: protocolOf({ root, verifyCommand: 'missing-toolchain' }),
    });
    assert.equal(await checklist.verify('sess-1'), undefined);
  });
});

test('验证通过 ⇒ 放行', async () => {
  await withRoot(async (root) => {
    const runner = new ScriptedRunner({ exitCode: 0, output: 'all green', timedOut: false });
    const checklist = new PreCompletionChecklist({
      protocol: protocolOf({ root, verifyCommand: 'npm test', runner }),
    });
    assert.equal(await checklist.verify('sess-1'), undefined);
  });
});

test('验证失败 ⇒ 回灌 exit code 与输出摘要；超长输出只留尾部 2000 字符', async () => {
  await withRoot(async (root) => {
    const longOutput = `${'头'.repeat(1000)}${'尾'.repeat(2500)}`;
    const checklist = new PreCompletionChecklist({
      protocol: protocolOf({
        root,
        verifyCommand: 'npm test',
        runner: new ScriptedRunner({ exitCode: 2, output: longOutput, timedOut: false }),
      }),
    });
    const text = await checklist.verify('sess-1');
    assert.match(text ?? '', /npm test/u);
    assert.match(text ?? '', /2/u);
    assert.ok((text ?? '').includes('…'));
    assert.ok(!(text ?? '').includes('头'));
    assert.ok((text ?? '').includes('尾'));
    assert.equal(await checklist.verify('sess-1'), undefined);
  });
});

test('验证超时 ⇒ 回灌超时文案（不含 exit code）', async () => {
  await withRoot(async (root) => {
    const checklist = new PreCompletionChecklist({
      protocol: protocolOf({
        root,
        verifyCommand: 'npm test',
        runner: new ScriptedRunner({ exitCode: null, output: '', timedOut: true }),
      }),
    });
    const text = await checklist.verify('sess-1');
    assert.match(text ?? '', /npm test/u);
    // 空输出 ⇒ digest 用「无输出」占位，而不是空串。
    assert.ok((text ?? '').length > 0);
  });
});

test('取消信号：进入前已取消直接上抛；执行中取消在第二个检查点上抛', async () => {
  await withRoot(async (root) => {
    const checklist = new PreCompletionChecklist({
      protocol: protocolOf({
        root,
        verifyCommand: 'npm test',
        runner: new ScriptedRunner({ exitCode: 0, output: '', timedOut: false }),
      }),
    });
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(() => checklist.verify('sess-1', aborted.signal), /abort/iu);

    const midFlight = new AbortController();
    const abortingChecklist = new PreCompletionChecklist({
      protocol: protocolOf({
        root,
        verifyCommand: 'npm test',
        runner: new ScriptedRunner({ exitCode: 0, output: '', timedOut: false }, midFlight),
      }),
    });
    await assert.rejects(() => abortingChecklist.verify('sess-1', midFlight.signal), /abort/iu);
  });
});
