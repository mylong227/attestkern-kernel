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

test('跨目录额外命令按同一版本共享一次结果，收尾工作区变化后撤销主结果', async () => {
  await withRoot(async root => {
    for (const mode of ['shared', 'changed', 'unknown'] as const) {
      let revision: string | undefined = mode === 'unknown' ? undefined : 'a';
      let runs = 0;
      const protocol = protocolOf({
        root, verifyCommand: 'extra',
        runner: { run: async () => { runs++; return { output: '', exitCode: 0, timedOut: false }; } },
      });
      const main = {
        schemaVersion: 1, state: 'passed', source: 'turn-end', reason: 'confirmed-tests', commandId: 'main',
        ...(revision && { before: revision, revision }),
        ...(mode === 'changed' && { remainingRuns: 2 }),
      } as const;
      const extra = mode === 'changed' ? 'b' : 'a';
      const check = new PreCompletionChecklist({
        protocol, observeRevision: async () => revision,
        inner: { kind: 'turn-end', verify: async () => assert.fail(), assess: async () => ({
          verification: main, blocker: undefined,
        }) },
        evidence: {
          commandId: value => value,
          assess: () => ({ verification: {
            schemaVersion: 1, state: 'passed', source: 'checklist', reason: 'confirmed-tests',
            commandId: 'extra', revision: extra, before: extra,
            ...(mode !== 'changed' && { remainingRuns: 1 }),
          }, blocker: undefined }),
        },
      });
      for (let n = 0; n < 2; n++) {
        const result = await check.assess('s', undefined, { id: 'turn' });
        assert.equal(result.verification.commandId, 'main');
        assert.equal(result.verification.remainingRuns, mode === 'changed' ? 2 : 1);
        assert.equal(result.verification.state, mode === 'shared' ? 'passed' : 'stale');
      }
      assert.equal(runs, mode === 'unknown' ? 2 : 1);
      revision = 'c';
      assert.equal((await check.progress())?.state, 'stale');
      assert.equal(runs, mode === 'unknown' ? 2 : 1);
    }
  });
});

test('回灌长失败摘要保留尾部且不重新发起命令', async () => {
  await withRoot(async root => {
    const check = new PreCompletionChecklist({
      protocol: protocolOf({ root }), lastFailure: () => 'omitted-' + 'x'.repeat(4000) + '-last',
    });
    const message = await check.verify('s');
    assert.ok(message?.includes('-last'));
    assert.equal(message?.includes('omitted-'), false);
  });
});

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

test('验证失败仅回灌命令名和退出码，不保留进程输出', async () => {
  await withRoot(async (root) => {
    const longOutput = `${'HEAD_'.repeat(1000)}${'TAIL_'.repeat(2500)}`;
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
    assert.doesNotMatch(text ?? '', /HEAD_|TAIL_/u);
    assert.match(text ?? '', /请在宿主端查看验证详情/u);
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
    // 不透传进程输出，仍保留可诊断的超时原因。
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
