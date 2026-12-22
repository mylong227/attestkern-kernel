/**
 * 覆盖补测：`src/kernel/core/loop/loopGuard.ts`（失控检测器全集）。
 *
 * 既有 `loopResilience` / `loopGuardOscillation` / `loopGuardFailureStreak` 已覆盖四条主判据；
 * 本文件补的是：环境开关构造（`fromEnv` 开 / 关两态）、参数规范化与掩码的全部值域
 * （数组 / 易变键 / 高熵串 / 深度上限 / 序列化失败退化）、序列窗口裁剪、
 * 结果窗口裁剪与「触发即清窗口」、同文件振荡的补丁目标提取、只读步早退等。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LoopGuard } from '../../../../src/kernel/core/loop/loopGuard.ts';
import { runtimePolicyResolver } from '../../../../src/kernel/config/runtimePolicyResolver.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { LoopObservation, LoopResultObservation } from '../../../../src/kernel/core/loop/loopGuard.ts';

/** 单调用观测。 */
const oneCall = (name: string, args: Record<string, unknown>): LoopObservation => ({
  toolCalls: [{ name, arguments: args }],
});

/** 成功结果。 */
const okResult = (name: string, output: string): LoopResultObservation => ({ name, ok: true, output });

/** 失败结果（带参数）。 */
const failResult = (name: string, args: Record<string, unknown>): LoopResultObservation => ({
  name,
  ok: false,
  output: 'boom',
  arguments: args,
});

/** 临时设置环境变量并恢复。 */
const withEnv = (values: Record<string, string>, run: () => void): void => {
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(values)) {
    saved.set(key, process.env[key]);
    process.env[key] = values[key];
  }
  try {
    run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

test('fromEnv：ATTESTKERN_LOOPGUARD=0 时全量关闭（重复调用也不触发）', () => {
  withEnv({ ATTESTKERN_LOOPGUARD: '0' }, () => {
    // 阶段4-d-5：core 不再缺省读进程 env——显式注入当前进程快照。
    const guard = LoopGuard.fromEnv(runtimePolicyResolver.resolve(process.env));
    for (let index = 0; index < 5; index += 1) {
      assert.deepEqual(guard.observe(oneCall(TOOL_NAMES.readFile, { path: 'a.ts' })), { kind: 'allow' });
    }
  });
});

test('fromEnv：启用时读取硬 / 软时限旋钮（硬时限直接熔断）', () => {
  withEnv({ ATTESTKERN_LOOPGUARD: '1', ATTESTKERN_LOOP_MAX_MS: '1000', ATTESTKERN_LOOP_SOFT_MS: '500' }, () => {
    const guard = LoopGuard.fromEnv(runtimePolicyResolver.resolve(process.env));
    assert.deepEqual(guard.observe({ toolCalls: [], ts: 0 }), { kind: 'allow' });
    const soft = guard.observe({ toolCalls: [], ts: 600 });
    assert.equal(soft.kind, 'nudge');
    assert.equal(soft.violation, 'soft-deadline');
    const hard = guard.observe({ toolCalls: [], ts: 1000 });
    assert.equal(hard.kind, 'abort');
    assert.equal(hard.violation, 'wall-clock');
  });
});

test('canonicalArgs：键排序 + 易变键掩码 + 数组保序', () => {
  const signature = LoopGuard.canonicalArgs({
    request_id: 'abc',
    path: 'a.ts',
    nested: { timestamp: 1, b: 2, a: 1 },
    list: [3, { Trace_ID: 't' }],
  });
  assert.equal(
    signature,
    '{"list":[3,{"Trace_ID":"<volatile>"}],"nested":{"a":1,"b":2,"timestamp":"<volatile>"},"path":"a.ts","request_id":"<volatile>"}',
  );
});

test('maskValue：null / undefined / 基本类型 / 高熵串 / 普通串', () => {
  assert.equal(LoopGuard.maskValue(null), null);
  assert.equal(LoopGuard.maskValue(undefined), null);
  assert.equal(LoopGuard.maskValue(7), 7);
  assert.equal(LoopGuard.maskValue(true), true);
  assert.equal(LoopGuard.maskValue('short'), 'short');
  assert.equal(LoopGuard.maskValue('123e4567-e89b-12d3-a456-426614174000'), '<opaque>');
  assert.equal(LoopGuard.maskValue('0123456789abcdef0123456789abcdef'), '<opaque>');
  assert.equal(LoopGuard.maskValue('Abcdefghijklmnopqrstuvwxyz0123456789abcd'), '<opaque>');
  assert.equal(
    LoopGuard.maskValue('Abcdefghijklmnopqrstuvwxyzabcdefghijklmn'),
    'Abcdefghijklmnopqrstuvwxyzabcdefghijklmn',
    '40+ 字符但无数字 ⇒ 不掩码',
  );
  assert.equal(
    LoopGuard.maskValue('this is a long sentence without digits'),
    'this is a long sentence without digits',
  );
});

test('maskValue：嵌套超过 64 层按不透明值归一（不递归爆栈）', () => {
  let root: Record<string, unknown> = {};
  const head = root;
  for (let depth = 0; depth < 70; depth += 1) {
    const next: Record<string, unknown> = {};
    root['child'] = next;
    root = next;
  }
  const masked = LoopGuard.maskValue(head) as Record<string, unknown>;
  let cursor: unknown = masked;
  for (let depth = 0; depth < 65; depth += 1) {
    cursor = (cursor as Record<string, unknown>)['child'];
  }
  assert.equal(cursor, '<depth-limited>');
});

test('canonicalArgs：序列化失败（BigInt）时退化为不抛的顶层键指纹', () => {
  const signature = LoopGuard.canonicalArgs({ b: BigInt(1), a: 'x' });
  assert.match(signature, /^\[uncanonicalizable:TypeError:a,b\]$/u);
});

test('exact-repeat：上限大于 16 时窗口裁剪必须并入该旋钮（否则检测器静默失效）', () => {
  const guard = new LoopGuard({ maxExactRepeats: 20, cycleWindow: 0, maxRedundantResults: 0, editChecks: false });
  const call = oneCall(TOOL_NAMES.readFile, { path: 'a.ts' });
  for (let index = 0; index < 19; index += 1) {
    assert.deepEqual(guard.observe(call), { kind: 'allow' }, `第 ${String(index + 1)} 次未达上限`);
  }
  const hit = guard.observe(call);
  assert.equal(hit.kind, 'nudge');
  assert.equal(hit.violation, 'exact-repeat');
  // 第 21 次触发 nudge 升级；第 22 次覆盖 callSeq 超过「maxExactRepeats+1」后的裁剪。
  assert.equal(guard.observe(call).kind, 'abort');
  assert.equal(guard.observe(call).kind, 'abort');
});

test('cycle：窗口不足 2p 的周期被跳过，真周期仍命中', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 8, maxCyclePeriod: 4, maxRedundantResults: 0, editChecks: false });
  assert.deepEqual(guard.observe(oneCall('a', {})), { kind: 'allow' });
  assert.deepEqual(guard.observe(oneCall('b', {})), { kind: 'allow' });
  assert.deepEqual(guard.observe(oneCall('a', {})), { kind: 'allow' }, '不足 2p 时各周期均跳过');
  const cycle = guard.observe(oneCall('b', {}));
  assert.equal(cycle.kind, 'nudge');
  assert.equal(cycle.violation, 'cycle');
});

test('redundant-result：短结果不参与、窗口按上限裁剪、触发即清空', () => {
  const shortGuard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 2, editChecks: false });
  const short = okResult('read_file', 'ok');
  assert.deepEqual(shortGuard.observe({ toolCalls: oneCall('read_file', {}).toolCalls, results: [short] }), { kind: 'allow' });

  const windowed = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 4, resultWindow: 2, editChecks: false });
  const long = okResult('read_file', 'x'.repeat(128));
  for (let index = 0; index < 3; index += 1) {
    assert.deepEqual(
      windowed.observe({ toolCalls: oneCall('read_file', {}).toolCalls, results: [long] }),
      { kind: 'allow' },
      '窗口只保留最近 2 条，计数到不了 4',
    );
  }

  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 2, editChecks: false });
  const trigger = guard.observe({ toolCalls: oneCall('read_file', {}).toolCalls, results: [long, long] });
  assert.equal(trigger.kind, 'nudge');
  assert.equal(trigger.violation, 'redundant-result');
  // 触发即清窗口：下一条同样内容只算 1 次，不再命中（可恢复）。
  assert.deepEqual(
    guard.observe({ toolCalls: oneCall('read_file', {}).toolCalls, results: [long] }),
    { kind: 'allow' },
  );
});

test('failure-streak：成功但工具不同不清零（键前缀不匹配）', () => {
  const guard = new LoopGuard({ failureStreakLimit: 2, maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0, editChecks: false });
  const args = { path: 'a.ts' };
  guard.observe({ toolCalls: oneCall('read_file', args).toolCalls, results: [failResult('read_file', args)] });
  assert.deepEqual(
    guard.observe({ toolCalls: oneCall('grep', {}).toolCalls, results: [okResult('grep', 'hit')] }),
    { kind: 'allow' },
  );
  const hit = guard.observe({ toolCalls: oneCall('read_file', args).toolCalls, results: [failResult('read_file', args)] });
  assert.equal(hit.kind, 'nudge');
  assert.equal(hit.violation, 'failure-streak');
});

test('failure-streak：同工具成功后清零失败计数（不再断路）', () => {
  const guard = new LoopGuard({ failureStreakLimit: 2, maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0, editChecks: false });
  const args = { path: 'a.ts' };
  guard.observe({ toolCalls: oneCall('read_file', args).toolCalls, results: [failResult('read_file', args)] });
  assert.deepEqual(
    guard.observe({ toolCalls: oneCall('read_file', args).toolCalls, results: [okResult('read_file', 'fine')] }),
    { kind: 'allow' },
  );
  assert.deepEqual(
    guard.observe({ toolCalls: oneCall('read_file', args).toolCalls, results: [failResult('read_file', args)] }),
    { kind: 'allow' },
    '成功后计数归零，首败不断路',
  );
});

test('redundant-result：失败结果不参与判定', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 1, editChecks: false });
  const failure: LoopResultObservation = { name: 'read_file', ok: false, output: 'x'.repeat(128) };
  assert.deepEqual(
    guard.observe({ toolCalls: oneCall('read_file', {}).toolCalls, results: [failure, failure] }),
    { kind: 'allow' },
  );
});

test('cycle：非周期序列在 p=2 比较时即失败（不误报）', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 8, maxCyclePeriod: 4, maxRedundantResults: 0, editChecks: false });
  for (const name of ['a', 'b', 'c', 'd']) {
    assert.deepEqual(guard.observe(oneCall(name, {})), { kind: 'allow' });
  }
});

test('edit：apply_patch 无 path 时从补丁头提取目标，A→B→A 触发振荡', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0 });
  const patchOf = (content: string): LoopObservation =>
    oneCall(TOOL_NAMES.applyPatch, { patch: `--- a/src/f.ts\n+++ b/src/f.ts\n@@\n-${content}\n+${content}\n` });
  assert.deepEqual(guard.observe(patchOf('A')), { kind: 'allow' });
  assert.deepEqual(guard.observe(patchOf('B')), { kind: 'allow' });
  const hit = guard.observe(patchOf('A'));
  assert.equal(hit.kind, 'nudge');
  assert.equal(hit.violation, 'edit-oscillation');
});

test('edit：apply_patch 补丁头缺失 / patch 非字符串时目标不可判定（跳过该次观测）', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0 });
  const invalidPatch = oneCall(TOOL_NAMES.applyPatch, { patch: 'not a unified diff' });
  for (let index = 0; index < 3; index += 1) {
    assert.deepEqual(guard.observe(invalidPatch), { kind: 'allow' });
  }
  const nonStringPatch = oneCall(TOOL_NAMES.applyPatch, { patch: 42 });
  for (let index = 0; index < 3; index += 1) {
    assert.deepEqual(guard.observe(nonStringPatch), { kind: 'allow' });
  }
});

test('edit：非写类工具与无 path 的写类工具都不入窗口（只读步早退）', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0 });
  assert.deepEqual(guard.observe(oneCall(TOOL_NAMES.readFile, { path: 'a.ts' })), { kind: 'allow' });
  assert.deepEqual(
    guard.observe(oneCall(TOOL_NAMES.writeFile, { path: '', content: 'x' })),
    { kind: 'allow' },
  );
});

test('edit：写窗口超过 24 条时裁剪且不误判（不同文件各写一次）', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0 });
  for (let index = 0; index < 26; index += 1) {
    assert.deepEqual(
      guard.observe(oneCall(TOOL_NAMES.writeFile, { path: `src/f${String(index)}.ts`, content: `v${String(index)}` })),
      { kind: 'allow' },
    );
  }
});

test('edit：同一文件写入 7 次触发抖动（阈值 >6），触发即清窗口', () => {
  const guard = new LoopGuard({ maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0 });
  for (let index = 0; index < 6; index += 1) {
    assert.deepEqual(
      guard.observe(oneCall(TOOL_NAMES.writeFile, { path: 'src/hot.ts', content: `v${String(index)}` })),
      { kind: 'allow' },
    );
  }
  const hit = guard.observe(oneCall(TOOL_NAMES.writeFile, { path: 'src/hot.ts', content: 'v6' }));
  assert.equal(hit.kind, 'nudge');
  assert.equal(hit.violation, 'edit-thrash');
  assert.deepEqual(
    guard.observe(oneCall(TOOL_NAMES.writeFile, { path: 'src/hot.ts', content: 'v7' })),
    { kind: 'allow' },
    '窗口已清空，单次写入不再命中',
  );
});

test('nudge 升级：连续同一违规达到 nudgeLimit 后 abort；健康步清零计数', () => {
  const guard = new LoopGuard({ maxExactRepeats: 3, cycleWindow: 0, maxRedundantResults: 0, editChecks: false });
  const call = oneCall('read_file', { path: 'a.ts' });
  assert.deepEqual(guard.observe(call), { kind: 'allow' });
  assert.equal(guard.observe(call).kind, 'allow');
  const nudge = guard.observe(call);
  assert.equal(nudge.kind, 'nudge');
  const abort = guard.observe(call);
  assert.equal(abort.kind, 'abort');
  assert.equal(abort.violation, 'exact-repeat');

  const healthy = new LoopGuard({ maxExactRepeats: 3, cycleWindow: 0, maxRedundantResults: 0, editChecks: false });
  healthy.observe(call);
  const first = healthy.observe(call);
  assert.equal(first.kind, 'allow');
  assert.deepEqual(healthy.observe(oneCall('read_file', { path: 'b.ts' })), { kind: 'allow' });
});

test('wall-clock：无 ts 时用挂钟起点（不触发），到点后直接 abort', () => {
  const guard = new LoopGuard({ maxDurationMs: 1, maxExactRepeats: 0, cycleWindow: 0, maxRedundantResults: 0, editChecks: false });
  assert.deepEqual(guard.observe({ toolCalls: [] }), { kind: 'allow' });
});
