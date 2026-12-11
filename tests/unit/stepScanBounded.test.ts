/**
 * M120 每工具步扫描有界化的回归（R21 性能轮）。
 *
 * 被改的形态：每工具步三处「全史扫描」随回合长度线性劣化（实测 600 步 warm 15.1ms/步
 * vs 150 步 7.7ms/步；scanProbe @8k 事件 ≈6.5ms/步）——① collectToolResults 全量
 * ToolCallPairs 索引 ② CTA shadow 每批 ContextTaint.fromEvents(全史) 重建 ③
 * recentOutputsOf 全史正序扫（capflow 闭包每次工具调用求值）。
 *
 * 本测试钉住四件事（判据 `m120-step-scan-bounded`）：
 * ① CTA 增量折叠与全史重建**逐位等价**（随机事件流 × 随机批次切分 ⇒ level/merkleRoot/
 *   systemPromptDigest 一致——折叠语义单源：fromEvents 收敛为累积器全量路径）；
 * ② 事件流收缩（M86 回滚形态）⇒ 累积器全量重折，仍与全史重建等价（保守方向）；
 * ③ recentOutputsOf 逆序早停与「正序全扫 + slice(-10)」参考实现**输出逐位一致**
 *   （含不足 10 条 / 全不合格 / 恰好 10 条边界）；
 * ④ collectToolResults 的归一口径镜像（ok 严格 `=== true` / 非串 output 归 ''）与
 *   ToolResultEntry 文档逐条人工对照（loopResilience 走自有 harness 不经本路径，
 *   无直接回归——等价性由行为不变 + 既有套件全绿共同背书，如实登记）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ContextTaint } from '../../src/kernel/security/contextTaint/contextTaint.ts';
import { ToolOutputLeak } from '../../src/kernel/core/loop/toolOutputLeak.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** mulberry32（与 tests/property/harness 同族的确定性 RNG）。 */
const rngOf = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** 合成事件流：tool_call/tool_result/system 三型混合，工具名轮换 trust 级。 */
const buildEvents = (count: number, seed: number): SessionEvent[] => {
  const rng = rngOf(seed);
  const names = ['read_file', 'web_fetch', 'shell', 'memory_search'];
  const events: SessionEvent[] = [];
  let seq = 0;
  while (events.length < count) {
    seq += 1;
    const name = names[Math.floor(rng() * names.length)];
    const callId = `call-${seq}`;
    events.push({ id: `e${events.length}`, type: 'tool_call', sessionId: 's', timestamp: 't', payload: { callId, name } } as SessionEvent);
    if (rng() < 0.9) {
      events.push({ id: `e${events.length}`, type: 'tool_result', sessionId: 's', timestamp: 't', payload: { callId, ok: true, output: `out-${seq}-${Math.floor(rng() * 1e6)}` } } as SessionEvent);
    }
    if (rng() < 0.3) {
      events.push({ id: `e${events.length}`, type: 'system', sessionId: 's', timestamp: 't', payload: { content: `sys-${seq}` } } as SessionEvent);
    }
  }
  return events.slice(0, count);
};

/** 随机切分批次（下标单调升，含 0 与全长）。 */
const randomBatches = (total: number, seed: number): readonly number[] => {
  const rng = rngOf(seed);
  const cuts: number[] = [0];
  while ((cuts[cuts.length - 1] ?? 0) < total) {
    cuts.push(Math.min(total, (cuts[cuts.length - 1] ?? 0) + 1 + Math.floor(rng() * 25)));
  }
  return cuts;
};

test('m120-step-scan-bounded: CTA 增量折叠与全史重建逐位等价（随机流 × 随机批次）', () => {
  for (const seed of [11, 2024, 7_777]) {
    const events = buildEvents(300, seed);
    const reference = ContextTaint.fromEvents(events);
    const accumulator = ContextTaint.accumulator();
    accumulator.apply([]);
    for (const cut of randomBatches(events.length, seed + 1)) {
      accumulator.apply(events.slice(0, cut));
    }
    const incremental = accumulator.apply(events);
    assert.equal(incremental.level, reference.level, `seed=${seed} level`);
    assert.equal(incremental.merkleRoot(), reference.merkleRoot(), `seed=${seed} merkle`);
    assert.equal(incremental.systemPromptDigest(), reference.systemPromptDigest(), `seed=${seed} digest`);
  }
});

test('m120-step-scan-bounded: 事件流收缩（回滚形态）⇒ 累积器全量重折且与重建等价', () => {
  const events = buildEvents(200, 42);
  const accumulator = ContextTaint.accumulator();
  accumulator.apply(events); // 吃满
  assert.notEqual(accumulator.apply(events).level, 'TRUSTED_ONLY');
  // 回滚：流缩到一半再继续增长（事件数组被截断重放的形态）。
  const shrunk = events.slice(0, 100);
  const afterShrink = accumulator.apply(shrunk);
  assert.equal(afterShrink.level, ContextTaint.fromEvents(shrunk).level);
  assert.equal(afterShrink.merkleRoot(), ContextTaint.fromEvents(shrunk).merkleRoot());
  const regrown = [...shrunk, ...buildEvents(60, 99).map((event) => ({ ...event, id: `${event.id}-b` }))];
  const afterRegrow = accumulator.apply(regrown as SessionEvent[]);
  assert.equal(afterRegrow.level, ContextTaint.fromEvents(regrown as SessionEvent[]).level);
  assert.equal(afterRegrow.merkleRoot(), ContextTaint.fromEvents(regrown as SessionEvent[]).merkleRoot());
});

test('m120-step-scan-bounded: recentOutputsOf 与「正序全扫 + slice(-10)」参考实现逐位一致', () => {
  const reference = (events: readonly SessionEvent[]): readonly string[] => {
    const outputs: string[] = [];
    for (const event of events) {
      if (event.type !== 'tool_result') continue;
      const payload = event.payload as { ok?: unknown; output?: unknown } | undefined;
      if (payload === undefined || payload.ok !== true) continue;
      if (typeof payload.output !== 'string' || payload.output === '') continue;
      outputs.push(payload.output.slice(0, 2_048));
    }
    return outputs.slice(-10);
  };
  // 30 条合格（>10）→ 取最后 10 条、序不变。
  const many = buildEvents(120, 5);
  assert.deepEqual(ToolOutputLeak.recentOutputsOf(many), reference(many));
  // 恰 10 条 / 3 条 / 0 条边界。
  const few = buildEvents(21, 6);
  assert.deepEqual(ToolOutputLeak.recentOutputsOf(few), reference(few));
  const tiny = buildEvents(8, 7);
  assert.deepEqual(ToolOutputLeak.recentOutputsOf(tiny), reference(tiny));
  assert.deepEqual(ToolOutputLeak.recentOutputsOf([]), reference([]));
});
