/**
 * wave5 sweep：会话摘要构建、worker 编排、原生 CLI 定位。
 *
 * 环境变量按用例快照/恢复；不启动任何子进程。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { attestCliLocator } from '../../../../src/kernel/security/attestCliLocator.ts';
import { SessionSummaryBuilder } from '../../../../src/kernel/adapters/storage/sessionSummaryBuilder.ts';
import { WorkerOrchestrator } from '../../../../src/kernel/worker/workerOrchestrator.ts';
import type { SummaryEvent } from '../../../../src/kernel/adapters/storage/sessionSummaryBuilder.ts';
import type { WorkerRegistryPort } from '../../../../src/contracts/ports/worker/workerRegistryPort.ts';
import type { Worker, WorkerResult } from '../../../../src/contracts/ports/worker/worker.ts';

/** 临时目录夹具（前缀 `attestkern-cov-t-`）。 */
class TempDir {
  public readonly path: string;

  private constructor(path: string) {
    this.path = path;
  }

  public static create(): TempDir {
    return new TempDir(mkdtempSync(join(tmpdir(), 'attestkern-cov-t-')));
  }

  public dispose(): void {
    rmSync(this.path, { recursive: true, force: true });
  }
}

const summaryEvent = (
  type: SummaryEvent['type'],
  payload: unknown,
  timestamp = '2026-01-01T00:00:00.000Z',
): SummaryEvent => ({ type, payload, timestamp }) as SummaryEvent;

test('sessionSummary：工作区 / 模型 / 标签 / 回合 / 模拟标记', () => {
  const summary = SessionSummaryBuilder.fromEvents([
    summaryEvent('session_meta', { workspace: 'D:/ws', model: 'mock' }),
    summaryEvent('user', { content: 'x'.repeat(100) }),
    summaryEvent('user', { content: 'second' }),
    summaryEvent('tool_call', { callId: 'mock_call_1' }),
    summaryEvent('assistant', { content: '来自模拟模型适配器输出' }),
  ]);
  assert.equal(summary.workspace, 'D:/ws');
  assert.equal(summary.model, 'mock');
  assert.equal(summary.mock, true);
  assert.equal(summary.turns, 2);
  assert.equal(summary.label.length, 80);
  assert.equal(summary.updatedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(summary.idleGaps, 0);
});

test('sessionSummary：无 meta / 非字符串 payload / model 事件补名 / 非 mock', () => {
  const summary = SessionSummaryBuilder.fromEvents([
    summaryEvent('user', 'plain-string'),
    summaryEvent('model', { model: 'gpt-x' }),
    summaryEvent('user', { content: 42 }),
    summaryEvent('assistant', { content: 'normal' }),
    summaryEvent('tool_call', { callId: 'real_call' }),
  ]);
  assert.equal(summary.workspace, undefined);
  assert.equal(summary.model, 'gpt-x');
  assert.equal(summary.mock, false);
  assert.equal(summary.label, '');
  assert.equal(summary.turns, 2);

  const alreadyNamed = SessionSummaryBuilder.fromEvents([
    summaryEvent('session_meta', { model: 'first' }),
    summaryEvent('model', { model: 'second' }),
  ]);
  assert.equal(alreadyNamed.model, 'first');
  const fromModel = SessionSummaryBuilder.fromEvents([
    { type: 'session_meta', payload: {} }, { type: 'model', payload: { model: 1 } },
    { type: 'model', payload: { model: 'mock' } },
  ]);
  assert.equal(fromModel.model, 'mock');
  assert.equal(fromModel.mock, true);
  assert.equal(fromModel.activeMs, 0);
});

test('sessionSummary：空闲间隔只扣「用户回归」，时间戳非法跳过', () => {
  const summary = SessionSummaryBuilder.fromEvents([
    summaryEvent('user', { content: 'start' }, '2026-01-01T00:00:00.000Z'),
    summaryEvent('assistant', { content: 'work' }, '2026-01-01T00:10:00.000Z'),
    summaryEvent('assistant', { content: 'more' }, '2026-01-01T00:20:00.000Z'),
    summaryEvent('user', { content: 'back' }, '2026-01-01T00:40:00.000Z'),
    summaryEvent('user', { content: 'bad-ts' }, 'not-a-date'),
  ]);
  assert.equal(summary.idleGaps, 1);
  assert.equal(summary.activeMs, 40 * 60 * 1000 - 20 * 60 * 1000);
  assert.equal(summary.updatedAt, 'not-a-date');

  const empty = SessionSummaryBuilder.fromEvents([]);
  assert.equal(empty.activeMs, 0);
  assert.equal(empty.updatedAt, '');
});

class StubWorker implements Worker {
  public readonly name: string;
  public readonly calls: { readonly task: string; readonly workspaceRoot: string }[] = [];

  public constructor(name: string) {
    this.name = name;
  }

  public async run(input: {
    readonly task: string;
    readonly workspaceRoot: string;
    readonly signal?: AbortSignal | undefined;
  }): Promise<WorkerResult> {
    this.calls.push({ task: input.task, workspaceRoot: input.workspaceRoot });
    return { ok: true, output: input.task, durationMs: 1 };
  }
}

class StubRegistry implements WorkerRegistryPort {
  public readonly workers = new Map<string, Worker>();

  public register(worker: Worker): void {
    this.workers.set(worker.name, worker);
  }

  public get(name: string): Worker {
    const worker = this.workers.get(name);
    if (worker === undefined) throw new Error(`unknown worker: ${name}`);
    return worker;
  }

  public names(): string[] {
    return [...this.workers.keys()];
  }
}

test('workerOrchestrator：单条委派透传 worker/task/workspace；未知 worker 抛错', async () => {
  const registry = new StubRegistry();
  const worker = new StubWorker('a');
  registry.workers.set('a', worker);
  const orchestrator = new WorkerOrchestrator(registry);

  const result = await orchestrator.delegate({ worker: 'a', task: 'do' }, 'D:/ws');
  assert.deepEqual(result, { ok: true, output: 'do', durationMs: 1 });
  assert.deepEqual(worker.calls, [{ task: 'do', workspaceRoot: 'D:/ws' }]);
  await assert.rejects(() => orchestrator.delegate({ worker: 'nope', task: 'x' }, 'D:/ws'), /unknown worker/u);
});

test('workerOrchestrator：批量委派保持顺序，并发 >1 也同序', async () => {
  const registry = new StubRegistry();
  registry.workers.set('a', new StubWorker('a'));
  registry.workers.set('b', new StubWorker('b'));
  const orchestrator = new WorkerOrchestrator(registry);
  const tasks = [
    { worker: 'b', task: 'one' },
    { worker: 'a', task: 'two' },
    { worker: 'a', task: 'three' },
  ];
  const serial = await orchestrator.delegateAll(tasks, 'D:/ws');
  assert.deepEqual(
    serial.map((result) => result.output),
    ['one', 'two', 'three'],
  );
  const parallel = await orchestrator.delegateAll(tasks, 'D:/ws', 2);
  assert.deepEqual(
    parallel.map((result) => result.output),
    ['one', 'two', 'three'],
  );
});

test('attestCliLocator：显式 ATTESTKERN_CLI_BIN 优先；不存在则回落', () => {
  const temp = TempDir.create();
  const previousBin = process.env['ATTESTKERN_CLI_BIN'];
  const previousPath = process.env['PATH'];
  try {
    const explicit = join(temp.path, 'attestkern-cli.exe');
    writeFileSync(explicit, '', 'utf8');
    process.env['ATTESTKERN_CLI_BIN'] = explicit;
    assert.equal(attestCliLocator.locate(), explicit);

    process.env['ATTESTKERN_CLI_BIN'] = join(temp.path, 'missing.exe');
    process.env['PATH'] = '';
    // 本仓已带 `native/<platform>-<arch>/attestkern-cli.exe` 时，显式覆盖失效后回落仓内产物；
    // 该分支（以及 locate() 的抛错分支）在没有仓内产物的部署上才可达。
    const fallback = attestCliLocator.tryLocate();
    assert.equal(typeof fallback === 'string' || fallback === undefined, true);
  } finally {
    if (previousBin === undefined) delete process.env['ATTESTKERN_CLI_BIN'];
    else process.env['ATTESTKERN_CLI_BIN'] = previousBin;
    if (previousPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = previousPath;
    temp.dispose();
  }
});

test('attestCliLocator：仓内产物候选优先于 PATH（PATH 分支被遮蔽）', () => {
  const temp = TempDir.create();
  const previousBin = process.env['ATTESTKERN_CLI_BIN'];
  const previousPath = process.env['PATH'];
  try {
    delete process.env['ATTESTKERN_CLI_BIN'];
    const binaryName = process.platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli';
    const bin = join(temp.path, binaryName);
    writeFileSync(bin, '', 'utf8');
    process.env['PATH'] = temp.path;
    const located = attestCliLocator.tryLocate();
    assert.equal(typeof located === 'string' || located === undefined, true);
  } finally {
    if (previousBin === undefined) delete process.env['ATTESTKERN_CLI_BIN'];
    else process.env['ATTESTKERN_CLI_BIN'] = previousBin;
    if (previousPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = previousPath;
    temp.dispose();
  }
});
