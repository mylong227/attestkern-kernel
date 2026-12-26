/**
 * attestkern-200c · util 热点缺口收口（第一批）：
 *  - `SessionSummarySidecar`：旁路负载的每一条形状闸门（版本 / size / summary 各字段 / 可选字段）；
 *  - `TextCharacterMerge`：早退等价、排序比较器的两侧、插入型相交判定。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { SessionSummarySidecar } from '../../../../src/kernel/adapters/storage/sessionSummarySidecar.ts';
import { TextCharacterMerge } from '../../../../src/kernel/adapters/tool/fs/merge/textCharacterMerge.ts';

/** 合法摘要。 */
const SUMMARY = {
  mock: false,
  label: 'demo',
  turns: 3,
  updatedAt: '2026-12-06T00:00:00.000Z',
  activeMs: 1000,
  idleGaps: 2,
  workspace: 'D:/w',
  model: 'm1',
};

/** 在临时目录里写一个旁路文件并读回。 */
const readWith = async (payload: unknown): Promise<unknown> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-200c-sidecar-'));
  try {
    const jsonl = join(dir, 'session.jsonl');
    await writeFile(jsonl, '{}\n', 'utf8');
    await writeFile(
      SessionSummarySidecar.sessionSummaryPath(jsonl),
      typeof payload === 'string' ? payload : JSON.stringify(payload),
      'utf8',
    );
    return await new SessionSummarySidecar().readSessionSummary(jsonl);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('sidecar：合法负载原样读出（含可选 workspace/model）', async () => {
  const stored = await readWith({ version: 1, size: 3, summary: SUMMARY });
  assert.deepStrictEqual(stored, { size: 3, summary: SUMMARY });
});

test('sidecar：合法负载但缺可选字段 ⇒ 读出时不含该键', async () => {
  const stored = (await readWith({
    version: 1,
    size: 1,
    summary: { mock: true, label: 'l', turns: 1, updatedAt: 't', activeMs: 0, idleGaps: 0 },
  })) as { summary: Record<string, unknown> };
  assert.strictEqual('workspace' in stored.summary, false);
  assert.strictEqual('model' in stored.summary, false);
});

test('sidecar：版本 / size / summary 形状不符一律视为无旁路', async () => {
  const cases: readonly unknown[] = [
    'not-json',
    null,
    [],
    { version: 2, size: 1, summary: SUMMARY },
    { version: 1, size: '1', summary: SUMMARY },
    { version: 1, size: Number.POSITIVE_INFINITY, summary: SUMMARY },
    { version: 1, size: -1, summary: SUMMARY },
    { version: 1, size: 1, summary: null },
    { version: 1, size: 1, summary: 'x' },
  ];
  for (const payload of cases) {
    assert.strictEqual(await readWith(payload), undefined);
  }
});

test('sidecar：summary 各字段类型不符逐条拒绝（mock/label/turns/updatedAt/activeMs/idleGaps）', async () => {
  const broken = [
    { ...SUMMARY, mock: 'no' },
    { ...SUMMARY, label: 7 },
    { ...SUMMARY, turns: '3' },
    { ...SUMMARY, turns: Number.NaN },
    { ...SUMMARY, updatedAt: 1 },
    { ...SUMMARY, activeMs: 'x' },
    { ...SUMMARY, activeMs: Number.POSITIVE_INFINITY },
    { ...SUMMARY, idleGaps: 'x' },
    { ...SUMMARY, idleGaps: Number.NaN },
    { ...SUMMARY, workspace: 7 },
    { ...SUMMARY, model: 7 },
  ];
  for (const summary of broken) {
    assert.strictEqual(await readWith({ version: 1, size: 1, summary }), undefined);
  }
});

test('sidecar：缺文件 / 写不出都失败静默（旁路不是事实源）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-200c-sidecar-'));
  try {
    const jsonl = join(dir, 'missing.jsonl');
    assert.strictEqual(await new SessionSummarySidecar().readSessionSummary(jsonl), undefined);
    // 目标父路径是普通文件（ENOTDIR）⇒ AtomicFileWriter 失败 ⇒ false（不抛错）。
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'x', 'utf8');
    const impossible = join(blocker, 'x.jsonl');
    assert.strictEqual(await new SessionSummarySidecar().writeSessionSummary(impossible, 1, SUMMARY), false);
    // 正常写入后能读回。
    assert.strictEqual(await new SessionSummarySidecar().writeSessionSummary(jsonl, 2, SUMMARY), true);
    assert.deepStrictEqual(await new SessionSummarySidecar().readSessionSummary(jsonl), {
      size: 2,
      summary: SUMMARY,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('字符级合并：两侧同一/与 base 同一的三条等价早退', () => {
  assert.deepStrictEqual(TextCharacterMerge.merge('a', 'b', 'b'), { ok: true, content: 'b' });
  assert.deepStrictEqual(TextCharacterMerge.merge('a', 'a', 'b'), { ok: true, content: 'b' });
  assert.deepStrictEqual(TextCharacterMerge.merge('a', 'b', 'a'), { ok: true, content: 'b' });
});

test('字符级合并：两侧相邻插入可叠加（插入型相交判定的两侧都走到）', () => {
  // ours 在位置 1 插入，theirs 在位置 2 插入 —— 不同点插入不算相交。
  const result = TextCharacterMerge.merge('abc', 'aXbc', 'abYc');
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.ok ? result.content : '', 'aXbYc');
});

test('字符级合并：排序比较器同时处理 ours/theirs 两种 side', () => {
  // 两侧各自改动不同字符区间，需要比较器把两侧 hunks 混排。
  const result = TextCharacterMerge.merge('abcdef', 'Xbcdef', 'abcdeY');
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.ok ? result.content : '', 'XbcdeY');
});

test('字符级合并：插入↔插入 / 插入↔区间 / 区间↔插入 四种相交形态', () => {
  // 同一点插入 ⇒ 相交。
  assert.strictEqual(TextCharacterMerge.merge('abc', 'aXbc', 'aYbc').ok, false);
  // 插入点落在对方区间内部 ⇒ 相交（覆盖 aInsert / bInsert 两条判定）。
  assert.strictEqual(TextCharacterMerge.merge('abcdef', 'abef', 'abcXdef').ok, false);
  assert.strictEqual(TextCharacterMerge.merge('abcdef', 'abcXdef', 'abef').ok, false);
  // 区间 ↔ 区间：两侧改同一段的不同内容 ⇒ 冲突；改相邻段 ⇒ 可叠加。
  assert.strictEqual(TextCharacterMerge.merge('abcdef', 'abXXef', 'abYYef').ok, false);
  const adjacent = TextCharacterMerge.merge('abcdef', 'Xbcdef', 'abcdeY');
  assert.strictEqual(adjacent.ok, true);
});
test('字符级合并：超过 MAX_CELLS 直接放弃（回落行级冲突）', () => {
  const big = 'a'.repeat(700);
  const result = TextCharacterMerge.merge(big, 'b'.repeat(700), 'c'.repeat(700));
  assert.deepStrictEqual(result, { ok: false, content: '' });
});
test('字符级合并：三处不同位置改动的混排（比较器两侧都参与排序）', () => {
  const base = 'abcdefghijklmnopqrst';
  const ours = 'abXXefghijklXXopqrst';
  const theirs = 'abcdefYYijklmnopqrst';
  const result = TextCharacterMerge.merge(base, ours, theirs);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.ok ? result.content : '', 'abXXefYYijklXXopqrst');
});
test('字符级合并：两处同样位置的区间冲突（比较器两个方向都被调用）', () => {
  const base = 'abcdefgh';
  const ours = 'abXXefYY';
  const theirs = 'abZZefWW';
  const result = TextCharacterMerge.merge(base, ours, theirs);
  assert.strictEqual(result.ok, false);
});
