/**
 * wave5 sweep：内存/文件小适配器——spill（LRU 字节上界）、todo（会话分桶）、
 * 时序图打分、决策 trace（fail-open 落盘）、运行时遥测（哈希链 + 篡改检出）。
 *
 * 落盘一律在 `attestkern-cov-t-` 临时目录；不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { FileDecisionTraceAdapter } from '../../../../src/kernel/adapters/decision/fileDecisionTraceAdapter.ts';
import { MemorySpill } from '../../../../src/kernel/adapters/spill/memorySpill.ts';
import { JsonlRuntimeTelemetry } from '../../../../src/kernel/governance/telemetry/jsonlRuntimeTelemetry.ts';
import { MemoryTodo } from '../../../../src/kernel/adapters/todo/memoryTodo.ts';
import { TemporalGraphScorer } from '../../../../src/kernel/adapters/memory/temporalGraphScorer.ts';
import type { DecisionTrace } from '../../../../src/contracts/ports/decision/decisionTrace/decisionTrace.ts';
import type { TodoItem } from '../../../../src/contracts/ports/runtime/todo/todoItem.ts';
import type { TemporalFactCard } from '../../../../src/kernel/adapters/memory/temporalFactCard.ts';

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

const todoOf = (id: string, text: string): TodoItem => ({
  id,
  content: text,
  status: 'pending',
});

test('memorySpill：默认上限、非法值回落、0 表示不限', async () => {
  const small = new MemorySpill({ maxBytes: 10 });
  const first = await small.spill('123456', 's');
  assert.equal(first.bytes, 6);
  const second = await small.spill('123456', 's');
  assert.deepEqual(small.stats(), { entries: 1, bytes: 6 });
  assert.equal(await small.read(first.id), undefined);
  assert.equal(await small.read(second.id), '123456');
  assert.equal(await small.read('missing'), undefined);

  const unlimited = new MemorySpill({ maxBytes: 0 });
  await unlimited.spill('x'.repeat(100), 's');
  assert.equal(unlimited.stats().entries, 1);

  for (const maxBytes of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const fallback = new MemorySpill({ maxBytes });
    assert.equal(fallback.name, 'memory');
    await fallback.spill('data', 's');
    assert.equal(fallback.stats().entries, 1);
  }
});

test('memorySpill：超限按 LRU 淘汰最旧，读命中续命', async () => {
  const spill = new MemorySpill({ maxBytes: 10 });
  const a = await spill.spill('aaaa', 's');
  const b = await spill.spill('bbbb', 's');
  assert.equal(await spill.read(a.id), 'aaaa');
  const c = await spill.spill('cccc', 's');
  assert.deepEqual(spill.stats(), { entries: 2, bytes: 8 });
  assert.equal(await spill.read(b.id), undefined);
  assert.equal(await spill.read(a.id), 'aaaa');
  assert.equal(await spill.read(c.id), 'cccc');

  const oversized = await spill.spill('z'.repeat(50), 's');
  assert.deepEqual(spill.stats(), { entries: 1, bytes: 50 });
  assert.equal(await spill.read(oversized.id), 'z'.repeat(50));
});

test('memoryTodo：按会话分桶、整表快照、默认全局桶', () => {
  const todo = new MemoryTodo();
  assert.equal(todo.name, 'memory');
  assert.deepEqual(todo.list('a'), []);

  todo.snapshot([todoOf('1', 'one')], 'a');
  todo.snapshot([todoOf('2', 'two')], 'b');
  todo.snapshot([todoOf('3', 'global')]);
  assert.deepEqual(todo.list('a'), [todoOf('1', 'one')]);
  assert.deepEqual(todo.list('b'), [todoOf('2', 'two')]);
  assert.deepEqual(todo.list(), [todoOf('3', 'global')]);

  const source = [todoOf('4', 'four')];
  todo.snapshot(source, 'a');
  source.push(todoOf('5', 'five'));
  assert.equal(todo.list('a').length, 1);
});

test('memoryTodo：会话桶超过上限淘汰最早，全局桶不参与淘汰', () => {
  const todo = new MemoryTodo();
  todo.snapshot([todoOf('g', 'global')]);
  for (let i = 0; i < MemoryTodo.MAX_SESSIONS; i += 1) {
    todo.snapshot([todoOf(`s${String(i)}`, 'x')], `s${String(i)}`);
  }
  assert.equal(todo.list().length, 1);
  assert.equal(todo.list('s0').length, 0);
  assert.equal(todo.list('s1').length, 1);
  todo.snapshot([todoOf('extra', 'x')], 'extra');
  assert.equal(todo.list('s1').length, 0);
  assert.equal(todo.list().length, 1);
  assert.equal(todo.list('extra').length, 1);
});

test('temporalGraphScorer：token 化（拉丁单词 + 数字，CJK 单字与二元组）', () => {
  const scorer = new TemporalGraphScorer();
  assert.deepEqual(scorer.tokensOf('C R2D2'), ['c', 'r2d2']);
  assert.deepEqual(scorer.tokensOf('部署端口'), ['部', '部署', '署', '署端', '端', '端口', '口']);
  assert.deepEqual(scorer.tokensOf(''), []);
  assert.deepEqual(scorer.tokensOf('!!!'), []);
});

test('temporalGraphScorer：加权重合度与同分 id 排序', () => {
  const scorer = new TemporalGraphScorer();
  const card: TemporalFactCard = {
    factId: 'fact-1',
    subject: 'deploy port',
    predicate: 'is',
    object: '8080',
    text: 'deploy port is 8080',
    validFrom: 1_700_000_000_000,
    validTo: undefined,
    recordedAt: 1_700_000_000_000,
    trust: 'trusted',
    expiresAt: undefined,
  };
  const query = new Set(scorer.tokensOf('deploy port 8080'));
  const score = scorer.score(query, card);
  assert.ok(score > 0 && score <= 1);
  assert.equal(scorer.score(new Set(), card), 0);
  assert.equal(
    scorer.score(query, { ...card, subject: '', predicate: '', object: '' }),
    0,
  );
  assert.equal(scorer.compareIds('a', 'a'), 0);
  assert.equal(scorer.compareIds('a', 'b'), -1);
  assert.equal(scorer.compareIds('b', 'a'), 1);
});

test('fileDecisionTrace：追加当日 JSONL；目录不可写时静默失败', () => {
  const temp = TempDir.create();
  try {
    const adapter = new FileDecisionTraceAdapter(temp.path);
    assert.equal(adapter.name, 'file-decision-trace');
    const trace = { sessionId: 's1', verdict: 'pass' } as unknown as DecisionTrace;
    adapter.record(trace);
    const day = new Date().toISOString().slice(0, 10);
    const file = join(temp.path, '.attestkern', 'decision-traces', `${day}.jsonl`);
    assert.equal(existsSync(file), true);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8').trim()), trace);

    const blockedRoot = join(temp.path, 'blocked');
    mkdirSync(blockedRoot);
    writeFileSync(join(blockedRoot, '.attestkern'), 'not-a-dir', 'utf8');
    const blocked = new FileDecisionTraceAdapter(blockedRoot);
    assert.doesNotThrow(() => blocked.record(trace));

    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    assert.doesNotThrow(() => adapter.record(cyclic as unknown as DecisionTrace));
  } finally {
    temp.dispose();
  }
});

const OBSERVATION = {
  id: 'obs-1',
  ts: '2026-01-01T00:00:00.000Z',
  kind: 'cycle' as const,
  operator: 'sweep',
  configSnapshot: { budget: 1 },
  metrics: { latency: 2 },
  provenance: 'production' as const,
};

test('runtimeTelemetry：未配置目标 ⇒ 零破坏旁路', () => {
  const telemetry = new JsonlRuntimeTelemetry();
  assert.equal(telemetry.name, 'jsonl-runtime-telemetry');
  assert.equal(telemetry.record(OBSERVATION), undefined);
  assert.deepEqual(telemetry.read(), []);
  assert.deepEqual(telemetry.verify(), { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 0 });
});

test('runtimeTelemetry：写入 / 读取 / 链校验 / 重启续链', () => {
  const temp = TempDir.create();
  try {
    const telemetry = new JsonlRuntimeTelemetry({ dir: temp.path });
    assert.equal(telemetry.record(OBSERVATION), 1);
    assert.equal(
      telemetry.record({ ...OBSERVATION, id: 'obs-2', metrics: { latency: 3 } }),
      2,
    );
    const rows = telemetry.read();
    assert.equal(rows.length, 2);
    assert.deepEqual(telemetry.verify(), { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 2 });

    const resumed = new JsonlRuntimeTelemetry({ path: join(temp.path, 'runtime-telemetry.log') });
    assert.equal(
      resumed.record({ ...OBSERVATION, id: 'obs-3', metrics: { latency: 4 } }),
      3,
    );
    assert.deepEqual(resumed.verify(), { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 3 });
  } finally {
    temp.dispose();
  }
});

test('runtimeTelemetry：篡改 / 缺链字段 / seq 错位 / prev 断链都能检出', () => {
  const temp = TempDir.create();
  try {
    const file = join(temp.path, 'runtime-telemetry.log');
    const telemetry = new JsonlRuntimeTelemetry({ path: file });
    telemetry.record(OBSERVATION);
    telemetry.record({ ...OBSERVATION, id: 'obs-2' });
    const original = readFileSync(file, 'utf8');

    const tampered = original
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    tampered[0] = { ...tampered[0], metrics: { latency: 99 } };
    writeFileSync(file, `${tampered.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    const broken = telemetry.verify();
    assert.equal(broken.ok, false);
    assert.match(broken.reason ?? '', /篡改/u);

    writeFileSync(file, original, 'utf8');
    const rows = original
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const missing = rows.map((row) => ({ ...row }));
    delete missing[1]?.['hash'];
    writeFileSync(file, `${missing.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    assert.match(
      (() => {
        const report = telemetry.verify();
        return report.reason ?? '';
      })(),
      /链字段/u,
    );

    const wrongSeq = rows.map((row) => ({ ...row }));
    wrongSeq[1] = { ...wrongSeq[1], seq: 5 };
    writeFileSync(file, `${wrongSeq.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    assert.match(
      (() => {
        const report = telemetry.verify();
        return report.reason ?? '';
      })(),
      /seq 与位置不符/u,
    );

    const wrongPrev = rows.map((row) => ({ ...row }));
    wrongPrev[1] = { ...wrongPrev[1], prev: 'f'.repeat(64) };
    writeFileSync(file, `${wrongPrev.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    assert.match(
      (() => {
        const report = telemetry.verify();
        return report.reason ?? '';
      })(),
      /prev 与前一条 hash 不匹配/u,
    );
  } finally {
    temp.dispose();
  }
});

test('runtimeTelemetry：旧格式（无链）三态为 unverifiable（不是健康）；坏行与 tombstone 跳过', () => {
  const temp = TempDir.create();
  try {
    const file = join(temp.path, 'runtime-telemetry.log');
    writeFileSync(
      file,
      `${JSON.stringify({ id: 'old', kind: 'cycle' })}\nnot-json\n${JSON.stringify({ kind: 'torn', bytes: 1 })}\n`,
      'utf8',
    );
    const telemetry = new JsonlRuntimeTelemetry({ path: file });
    assert.equal(telemetry.read().length, 1);
    const report = telemetry.verify();
    assert.equal(report.state, 'unverifiable');
    assert.equal(report.ok, false, '不可校验不是健康（旧契约的 ok:null 会把哨兵读绿）');
    assert.equal(report.legacy, true);
    assert.equal(report.chainFieldsMissing, false);
    assert.equal(report.count, 1);
    assert.match(report.reason ?? '', /旧格式/u);

    writeFileSync(file, '', 'utf8');
    assert.deepEqual(telemetry.verify(), { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 0 });
  } finally {
    temp.dispose();
  }
});
