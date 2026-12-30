/**
 * 覆盖率补测（wave2 / protocols-derive）：autonomy/subagent 支撑类。
 *
 * 覆盖 `WorkflowGuard` / `WorkflowRunLock` / `WorkflowRunLog` / `WorkflowIsolation` /
 * `WorkflowIsolatedRun` / `CancellableModel`。git 操作用临时本机仓库。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'vitest';

import type { ModelOutput, ModelPort, ModelRequest } from '../../../../src/contracts/ports/model/model.ts';
import type { SubagentExecutionPorts } from '../../../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { WorkflowStep } from '../../../../src/contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowDef } from '../../../../src/contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowStepGuard } from '../../../../src/contracts/ports/autonomy/workflowStepGuard.ts';
import type { WorkflowStepStatus } from '../../../../src/contracts/ports/autonomy/workflowStepStatus.ts';
import { WorkflowGuard } from '../../../../src/kernel/autonomy/workflowGuard.ts';
import { WorkflowRunLock } from '../../../../src/kernel/autonomy/workflowRunLock.ts';
import { WorkflowRunLog } from '../../../../src/kernel/autonomy/workflowRunLog.ts';
import { WorkflowIsolationCreator } from '../../../../src/kernel/autonomy/workflowIsolation/workflowIsolationCreator.ts';
import { WorkflowIsolatedRun } from '../../../../src/kernel/autonomy/workflowIsolatedRun.ts';
import { WorkflowSpecError } from '../../../../src/kernel/autonomy/workflowSpecError.ts';
import { CancellableModel } from '../../../../src/kernel/subagent/cancellableModel.ts';
import { CancelledError } from '../../../../src/foundation/cancelledError.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';

const workspaceOf = async (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

/** 初始化一个可被 git worktree 使用的最小仓库。 */
const initGitRepo = (root: string): void => {
  const options = { cwd: root, stdio: 'ignore' as const };
  execFileSync('git', ['init'], options);
  execFileSync('git', ['config', 'user.email', 'cov@example.test'], options);
  execFileSync('git', ['config', 'user.name', 'cov'], options);
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], options);
  return;
};

const commitFile = (root: string, name: string, content: string): void => {
  writeFileSync(join(root, name), content, 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });
};

describe('WorkflowGuard', () => {
  const stepOf = (id: string, when?: unknown, dependsOn?: string[]): WorkflowStep =>
    ({
      id,
      prompt: id,
      ...(when !== undefined ? { when } : {}),
      ...(dependsOn !== undefined ? { dependsOn } : {}),
    }) as unknown as WorkflowStep;

  test('validate：形状 / 引用 / 终态 / 正则 fail-closed', () => {
    WorkflowGuard.validate([stepOf('a'), stepOf('b', { step: 'a', status: 'done' }, ['a'])]);
    const invalid: readonly { readonly steps: readonly WorkflowStep[]; readonly pattern: RegExp }[] = [
      { steps: [stepOf('b', 'nope', ['a'])], pattern: /when 必须是对象/u },
      { steps: [stepOf('b', { status: 'done' })], pattern: /when\.step 必须是非空字符串/u },
      { steps: [stepOf('b', { step: 'a' })], pattern: /when\.status 必须是非空字符串/u },
      { steps: [stepOf('b', { step: 'a', status: 'done', outputMatches: 5 })], pattern: /outputMatches 必须是字符串/u },
      {
        steps: [stepOf('b', { step: 'a', status: 'done', outputMatches: 'x'.repeat(201) })],
        pattern: /过长/u,
      },
      { steps: [stepOf('a'), stepOf('b', { step: 'missing', status: 'done' }, ['a'])], pattern: /不存在/u },
      { steps: [stepOf('a', { step: 'a', status: 'done' }, ['a'])], pattern: /不得引用自身/u },
      { steps: [stepOf('a'), stepOf('b', { step: 'a', status: 'done' })], pattern: /dependsOn/u },
      { steps: [stepOf('a'), stepOf('b', { step: 'a', status: 'blocked' }, ['a'])], pattern: /GUARDABLE|只能是/u },
      {
        steps: [stepOf('a'), stepOf('b', { step: 'a', status: 'failed', outputMatches: 'x' }, ['a'])],
        pattern: /哑条件/u,
      },
      {
        steps: [stepOf('a'), stepOf('b', { step: 'a', status: 'done', outputMatches: '(' }, ['a'])],
        pattern: /不是合法正则/u,
      },
    ];
    for (const entry of invalid) {
      assert.throws(() => WorkflowGuard.validate(entry.steps), entry.pattern);
    }
  });

  test('decide：未记录 / 终态不符 / 无正则 / 命中 / 未命中 / 超长截断', () => {
    const guard: WorkflowStepGuard = { step: 'a', status: 'done' };
    assert.match(WorkflowGuard.decide(guard, new Map<string, WorkflowStepStatus>(), {}).reason, /尚无终态/u);
    assert.match(
      WorkflowGuard.decide(guard, new Map<string, WorkflowStepStatus>([['a', 'failed']]), {}).reason,
      /终态为 failed/u,
    );
    assert.deepEqual(WorkflowGuard.decide(guard, new Map<string, WorkflowStepStatus>([['a', 'done']]), {}), {
      run: true,
      reason: '',
    });
    const matched: WorkflowStepGuard = { step: 'a', status: 'done', outputMatches: 'ok' };
    assert.equal(
      WorkflowGuard.decide(matched, new Map<string, WorkflowStepStatus>([['a', 'done']]), { a: 'ok!' }).run,
      true,
    );
    assert.match(
      WorkflowGuard.decide(matched, new Map<string, WorkflowStepStatus>([['a', 'done']]), { a: 'nope' }).reason,
      /产出不匹配/u,
    );
    const longGuard: WorkflowStepGuard = { step: 'a', status: 'done', outputMatches: 'needle' };
    const longText = `${'x'.repeat(WorkflowGuard.MAX_MATCH_CHARS)}needle`;
    assert.equal(
      WorkflowGuard.decide(longGuard, new Map<string, WorkflowStepStatus>([['a', 'done']]), { a: longText }).run,
      false,
    );
  });
});

describe('WorkflowRunLock', () => {
  test('pathOf 校验；acquire/release/isHeld；同进程重复加锁拒绝', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-lock-');
    try {
      const lock = new WorkflowRunLock(workspace);
      assert.throws(() => lock.pathOf('../escape'), WorkflowSpecError);
      const runId = 'run-cov-1';
      assert.equal(lock.isHeld(runId), false);
      const info = lock.acquire(runId);
      assert.equal(info.pid, process.pid);
      assert.equal(lock.isHeld(runId), true);
      assert.throws(() => lock.acquire(runId), /另一进程/u);
      lock.release(runId);
      assert.equal(lock.isHeld(runId), false);
      lock.release(runId);
      lock.acquire(runId);
      lock.release(runId);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('陈旧锁（持锁 PID 已死）可接管；非本人锁不越权删除', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-lock-stale-');
    try {
      const lock = new WorkflowRunLock(workspace);
      const runId = 'run-stale';
      const path = lock.pathOf(runId);
      const stale = { pid: 999_999_999, host: hostname(), at: new Date().toISOString(), runId };
      mkdirSync(join(workspace, '.attestkern', 'graph-runs'), { recursive: true });
      await writeFile(path, `${JSON.stringify(stale)}\n`, 'utf8');
      const taken = lock.acquire(runId);
      assert.equal(taken.pid, process.pid);
      await writeFile(
        path,
        `${JSON.stringify({ pid: 999_999_998, host: hostname(), at: new Date().toISOString(), runId })}\n`,
        'utf8',
      );
      lock.release(runId);
      assert.equal(existsSync(path), true, '不得删除他人的锁');
      await writeFile(path, '{broken', 'utf8');
      assert.equal(lock.isHeld(runId), true, '不可解析的锁按跨主机处理（保守视为持有）');
      lock.release(runId);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('WorkflowRunLog', () => {
  test('create/append/read 折叠：done 产出、重跑作废旧终态、中断标记', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-runlog-');
    try {
      const log = new WorkflowRunLog(workspace);
      const def: WorkflowDef = {
        name: 'runlog',
        steps: [{ id: 'a', prompt: 'A' }, { id: 'b', prompt: 'B' }],
      };
      const runId = 'run-cov-log';
      assert.throws(() => log.pathOf('bad/id'), WorkflowSpecError);
      assert.ok(WorkflowRunLog.newRunId('x').length > 0);
      const header = log.create(def, runId, 2);
      assert.equal(header.runId, runId);
      assert.equal(header.specHash, WorkflowRunLog.hashSpec(def));
      log.appendStepStart(runId, 'a', 1);
      log.appendStepEnd(runId, { id: 'a', status: 'done', attempt: 1, output: 'a-out', steps: 1, durationMs: 1 });
      log.appendStepStart(runId, 'b', 1);
      const replay = log.read(runId);
      assert.equal(replay.statuses.get('a'), 'done');
      assert.equal(replay.outputs.get('a'), 'a-out');
      assert.equal(replay.interrupted.has('b'), true);
      log.appendStepStart(runId, 'a', 2);
      log.appendStepEnd(runId, { id: 'a', status: 'failed', attempt: 2, error: 'boom', steps: 0, durationMs: 1 });
      log.appendRunEnd(runId, false);
      const afterRetry = log.read(runId);
      assert.equal(afterRetry.statuses.get('a'), 'failed');
      assert.equal(afterRetry.outputs.has('a'), false);
      assert.equal(afterRetry.attempts.get('a'), 2);
      assert.equal(afterRetry.ended, true);
      assert.throws(() => log.read('run-missing'), /找不到运行日志/u);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('create：同 runId 新运行清掉轮转段 .1，且首行 runId 必须与请求一致', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-runlog-rotate-');
    try {
      const log = new WorkflowRunLog(workspace);
      const runId = 'run-rotate';
      const path = log.pathOf(runId);
      mkdirSync(join(workspace, '.attestkern', 'graph-runs'), { recursive: true });
      const oldDef: WorkflowDef = { name: 'old', steps: [] };
      const oldHeader = { t: 'run.start', runId, specHash: WorkflowRunLog.hashSpec(oldDef), maxConcurrency: 1, at: 'x', spec: oldDef };
      await writeFile(`${path}.1`, `${JSON.stringify(oldHeader)}\n${JSON.stringify({ t: 'run.end', ok: true, at: 'x' })}\n`, 'utf8');
      const def: WorkflowDef = { name: 'rotate', steps: [{ id: 'a', prompt: 'A' }] };
      log.create(def, runId, 1);
      const replay = log.read(runId);
      assert.equal(replay.header.name, 'rotate', '新运行不得继承旧轮转段的 header');
      assert.equal(replay.ended, false, '新运行不得继承旧运行的 run.end');
      await writeFile(
        path,
        `${JSON.stringify({ ...oldHeader, runId: 'someone-else' })}\n`,
        'utf8',
      );
      assert.throws(() => log.read(runId), /首行 runId 与请求不符/u);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('read：缺 run.start / 中间行损坏 / 末行损坏容忍 / specHash 自校验失败', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-runlog-bad-');
    try {
      const log = new WorkflowRunLog(workspace);
      const runId = 'run-bad';
      const path = log.pathOf(runId);
      mkdirSync(join(workspace, '.attestkern', 'graph-runs'), { recursive: true });
      const def: WorkflowDef = { name: 'bad', steps: [{ id: 'a', prompt: 'A' }] };
      const header = { t: 'run.start', runId, specHash: WorkflowRunLog.hashSpec(def), maxConcurrency: 1, at: 'x', spec: def };
      await writeFile(path, `${JSON.stringify({ t: 'step.end', id: 'a', status: 'done', attempt: 1, steps: 0, durationMs: 0, at: 'x' })}\n`, 'utf8');
      assert.throws(() => log.read(runId), /缺少 run.start/u);
      await writeFile(
        path,
        `${JSON.stringify(header)}\n{broken-middle\n${JSON.stringify({ t: 'run.end', ok: true, at: 'x' })}\n`,
        'utf8',
      );
      assert.throws(() => log.read(runId), /损坏/u);
      await writeFile(
        path,
        `${JSON.stringify(header)}\n${JSON.stringify({ t: 'run.end', ok: true, at: 'x' })}\n{broken-last`,
        'utf8',
      );
      assert.equal(log.read(runId).ended, true);
      await writeFile(path, `${JSON.stringify({ ...header, specHash: '0'.repeat(64) })}\n`, 'utf8');
      assert.throws(() => log.read(runId), /自校验失败/u);
      assert.equal(typeof (await readFile(path, 'utf8')), 'string');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('WorkflowIsolation / WorkflowIsolatedRun', () => {
  test.each(['missing', 'incompatible', 'compatible', 'conflict', 'changed-during-check'])(
    '合并后父树独立验收，未交付时保留补丁与失败上下文 %s', async mode => {
      const repo = await workspaceOf('wf-integrated-');
      const supports = async (root: string): Promise<boolean> => {
        const versions: number[] = JSON.parse(await readFile(join(root, 'api.json'), 'utf8'));
        return versions.includes(Number(await readFile(join(root, 'client.txt'), 'utf8')));
      };
      try {
        initGitRepo(repo);
        await writeFile(join(repo, 'api.json'), '[1,2]');
        commitFile(repo, 'client.txt', '1');
        await writeFile(join(repo, 'api.json'), mode === 'compatible' || mode === 'changed-during-check' ? '[1,2,3]' : '[1]');
        if (mode === 'conflict') await writeFile(join(repo, 'client.txt'), '01');
        assert.equal(await supports(repo), true);
        let checks = 0;
        const out = await WorkflowIsolatedRun.run({
          isolate: true, repoRoot: repo,
          verifyIntegration: mode === 'missing' ? undefined : async root => {
            checks++;
            assert.equal(root, repo);
            const ok = await supports(root);
            if (mode === 'changed-during-check') await writeFile(join(root, 'client.txt'), '3');
            return ok;
          },
        }, async root => {
          await writeFile(join(root, 'client.txt'), '2');
          assert.equal(await supports(root), true);
          return { ok: true };
        });
        assert.equal(out.ok, mode === 'compatible');
        assert.equal(checks, mode === 'conflict' || mode === 'missing' ? 0 : 1);
        assert.ok(out.integration?.baseline);
        if (!out.ok) {
          const path = out.integration?.patchPath;
          assert.ok(path);
          assert.match(await readFile(path, 'utf8'), /client.txt/u);
          const context = JSON.parse(await readFile(join(dirname(path), 'integration.json'), 'utf8'));
          assert.equal(context.state, mode === 'missing' ? 'requires-verification' :
            mode === 'conflict' ? 'apply-failed' : 'verification-failed');
          assert.equal(context.baseline, out.integration.baseline);
          await rm(dirname(path), { recursive: true, force: true });
        } else {
          assert.equal(out.integration.state, 'verified');
          assert.ok(out.integration.revision);
          assert.notEqual(out.integration.revision, out.integration.baseline);
        }
        if (mode === 'missing' || mode === 'conflict') assert.equal(await supports(repo), true);
        if (mode === 'incompatible') assert.equal(await supports(repo), false);
      } finally { await rm(repo, { recursive: true, force: true }); }
    }, 120_000,
  );

  test('隔离运行：成功提交回主仓、失败丢弃、门禁拒绝即丢弃', async () => {
    const repo = await workspaceOf('attestkern-cov-g-iso-');
    try {
      initGitRepo(repo);
      commitFile(repo, 'base.txt', 'base');
      const seen: string[][] = [];
      const committed = await WorkflowIsolatedRun.run(
        { isolate: true, repoRoot: repo, guard: async (paths) => { seen.push([...paths]); } },
        async (root) => {
          await writeFile(join(root, 'new.txt'), 'from-isolation');
          return { ok: true };
        },
      );
      assert.equal(committed.ok, true);
      assert.deepEqual(seen, [['new.txt']]);
      assert.equal(await readFile(join(repo, 'new.txt'), 'utf8'), 'from-isolation');

      await WorkflowIsolatedRun.run({ isolate: true, repoRoot: repo }, async (root) => {
        await writeFile(join(root, 'discarded.txt'), 'x');
        return { ok: false };
      });
      assert.equal(existsSync(join(repo, 'discarded.txt')), false);

      await assert.rejects(
        WorkflowIsolatedRun.run(
          { isolate: true, repoRoot: repo, guard: async () => { throw new Error('门禁拒绝'); } },
          async (root) => {
            await writeFile(join(root, 'blocked.txt'), 'x');
            return { ok: true };
          },
        ),
        /门禁拒绝/u,
      );
      assert.equal(existsSync(join(repo, 'blocked.txt')), false);

      const plain = await WorkflowIsolatedRun.run(
        { isolate: false, repoRoot: repo },
        async (root) => ({ ok: true, root }),
      );
      assert.equal(plain.root, repo);

      assert.throws(() => new WorkflowIsolationCreator().create(join(repo, 'not-a-repo')), /需要可用的 git 仓库/u);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  }, 120_000);

  test('runWorkflow：persist 显式拒绝；非 git 工作区 fail-closed', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-isowf-');
    try {
      const ports = { workspaceRoot: workspace, sandbox: new PassthroughSandbox() } as unknown as SubagentExecutionPorts;
      await assert.rejects(
        WorkflowIsolatedRun.runWorkflow(ports, { persist: true }, { name: 'x', steps: [] }),
        /不支持 persist/u,
      );
      await assert.rejects(
        WorkflowIsolatedRun.runWorkflow(ports, {}, { name: 'x', steps: [] }),
        /需要可用的 git 仓库/u,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('CancellableModel', () => {
  const outputOf = (text: string): ModelOutput => ({ text, toolCalls: [], finishReason: 'stop' });

  class InnerModel implements ModelPort {
    public readonly name = 'inner';
    public readonly seen: AbortSignal[] = [];

    public async generate(request: ModelRequest): Promise<ModelOutput> {
      this.seen.push(request.signal as AbortSignal);
      return outputOf('generated');
    }
  }

  class StreamingModel implements ModelPort {
    public readonly name = 'streaming';
    public readonly seen: AbortSignal[] = [];

    public async generate(request: ModelRequest): Promise<ModelOutput> {
      this.seen.push(request.signal as AbortSignal);
      return outputOf('generated');
    }

    public async stream(request: ModelRequest): Promise<ModelOutput> {
      this.seen.push(request.signal as AbortSignal);
      return outputOf('streamed');
    }
  }

  test('generate / stream 透传联动信号；父信号缺失时透出原端口', async () => {
    const inner = new InnerModel();
    const parent = new AbortController();
    const wrapped = CancellableModel.cancellableModel(inner, parent.signal);
    assert.equal(wrapped.name, 'inner');
    assert.deepEqual(await wrapped.generate({} as ModelRequest), outputOf('generated'));
    assert.equal(inner.seen.length, 1);
    assert.equal(wrapped.stream, undefined);

    const streaming = new StreamingModel();
    const streamingParent = new AbortController();
    const streamWrapper = CancellableModel.cancellableModel(streaming, streamingParent.signal);
    assert.ok(streamWrapper.stream !== undefined);
    await streamWrapper.stream?.({} as ModelRequest, {} as never);
    assert.equal(streaming.seen.length, 1);
    streamingParent.abort('user');
    const own = new AbortController();
    const linked = CancellableModel.linkSignals(streamingParent.signal, own.signal);
    assert.equal(linked.signal.aborted, true);
    assert.equal(linked.signal.reason, 'user');
    linked.dispose();
  });

  test('withCancel：父已取消直接抛 CancelledError；信号联动与解绑', async () => {
    const parent = new AbortController();
    parent.abort({ custom: 'why' });
    await assert.rejects(
      CancellableModel.withCancel(parent.signal, undefined, async () => 'never'),
      (error: unknown) => error instanceof CancelledError,
    );
    const active = new AbortController();
    const own = new AbortController();
    const result = await CancellableModel.withCancel(active.signal, own.signal, async (signal) => {
      own.abort('timeout');
      return signal.aborted;
    });
    assert.equal(result, true);
    const same = CancellableModel.linkSignals(active.signal, undefined);
    assert.equal(same.signal, active.signal);
    assert.equal(same.dispose(), undefined);
    const ownAborted = new AbortController();
    ownAborted.abort('shutdown');
    assert.equal(CancellableModel.linkSignals(active.signal, ownAborted.signal).signal, ownAborted.signal);
    const both = CancellableModel.linkSignals(active.signal, new AbortController().signal);
    const retained = CancellableModel.linkSignals(active.signal, new AbortController().signal);
    both.dispose();
    active.abort('loop-guard');
    assert.equal(retained.signal.aborted, true);
    assert.equal(retained.signal.reason, 'loop-guard');
    retained.dispose();
    assert.equal(both.signal.aborted, false, 'dispose 后不再联动');
  });

  test('reasonOf：五类字符串 / custom 对象 / 兜底 user', () => {
    const make = (reason: unknown): AbortSignal => {
      const controller = new AbortController();
      controller.abort(reason);
      return controller.signal;
    };
    for (const reason of ['user', 'timeout', 'loop-guard', 'shutdown', 'parent'] as const) {
      assert.equal(CancellableModel.reasonOf(make(reason)), reason);
    }
    assert.deepEqual(CancellableModel.reasonOf(make({ custom: 'why' })), { custom: 'why' });
    assert.equal(CancellableModel.reasonOf(make({ other: 1 })), 'user');
    assert.equal(CancellableModel.reasonOf(make(undefined)), 'user');
  });
});

describe('CR2 工作流运行日志', () => {
  test('H5：replay 保留 truncated/aborted/verificationState', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-runlog-flags-');
    try {
      const log = new WorkflowRunLog(workspace);
      const def: WorkflowDef = { name: 'flags', steps: [{ id: 'a', prompt: 'A' }] };
      log.create(def, 'run-flags', 1);
      log.appendStepEnd('run-flags', {
        id: 'a',
        status: 'done',
        attempt: 1,
        output: 'half',
        steps: 1,
        durationMs: 1,
        truncated: true,
        aborted: true,
        verificationState: 'unverified',
      });
      const replay = log.read('run-flags');
      assert.equal(replay.truncated.has('a'), true);
      assert.equal(replay.aborted.has('a'), true);
      assert.equal(replay.verification.get('a'), 'unverified');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('M15：单行产出封顶 + 超限轮转后仍可读', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-runlog-rotate-');
    try {
      const log = new WorkflowRunLog(workspace);
      const def: WorkflowDef = { name: 'rotate', steps: [{ id: 'a', prompt: 'A' }] };
      log.create(def, 'run-rotate', 1);
      const big = 'x'.repeat(1_500_000);
      for (let index = 0; index < 9; index += 1) {
        log.appendStepEnd('run-rotate', {
          id: `s-${String(index)}`,
          status: 'done',
          attempt: 1,
          output: big,
          steps: 1,
          durationMs: 1,
        });
      }
      const replay = log.read('run-rotate');
      assert.equal(replay.header.runId, 'run-rotate', '轮转后 run.start 必须仍可读');
      assert.ok(replay.statuses.size > 0);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
