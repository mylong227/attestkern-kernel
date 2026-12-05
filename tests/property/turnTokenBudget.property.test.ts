/**
 * 属性判据：TurnTokenBudget 是回合内的唯一账本（预算扣减与实测口径守恒）。
 *
 * 记号：一次调用 = `outputLimit(request, kind)` 放行后 `record(request, output, kind)` 入账；
 * 端点上报用量时记 `(prompt, total)`，没上报时账本按本地估算入账（输入按用途口径 + 输出文本估算）。
 *
 * 不变量（对任意「上报 / 未上报 × 三种用途」的调用序列成立）：
 *  1. 实测累计 == Σ 上报的 totalTokens（未上报的调用不计；与预算是否配置无关）；
 *  2. 预算消耗 == Σ（上报值 ?? 本地估算），逐位守恒且单调不减；
 *  3. 用途只影响「下一次调用能用多少」与未上报时的本地口径，不影响上报口径的入账；
 *  4. 上报不超过账本预留输入的端点击不穿上限：step 用途的消耗连同软限余量不越过上限，
 *     其余用途不越过上限。
 *
 * 反推口径：探测请求不带输出上限，它拿到的放行额度 = 上限 − 已消耗 − 探测请求自身的输入。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TurnTokenBudget, type TurnCallKind } from '../../src/kernel/core/turn/turnTokenBudget.ts';
import { TokenBudgetExceededError } from '../../src/kernel/core/turn/tokenBudgetExceededError.ts';
import { TokenEstimator } from '../../src/kernel/context/tokenEstimator.ts';
import type { ModelOutput } from '../../src/contracts/ports/model/model.ts';
import { property, rng, type Random } from './harness.ts';

const KINDS: readonly TurnCallKind[] = ['step', 'finalizing', 'auxiliary'];
/** 足够大的上限：守恒判据只看账目，不让「预算耗尽」提前截断序列。 */
const LIMIT = 1_000_000;

const requestOf = (random: Random) => ({ messages: [{ role: 'user' as const, content: random.string(40) }], tools: [] });
type LedgerRequest = ReturnType<typeof requestOf>;

/** 固定探测请求（收尾用途放行：不吃软限余量）。 */
const PROBE: LedgerRequest = { messages: [{ role: 'user', content: 'probe' }], tools: [] };

/** 输入的本地估算（消息 + 工具 schema），即账本的未校准口径。 */
const inputOf = (estimator: TokenEstimator, request: LedgerRequest): number =>
  estimator.estimateMessages(request.messages) + estimator.estimate(JSON.stringify(request.tools));

/** 账本为一次调用预留的输入：辅助用途走字节保守口径，其余走本地估算。 */
const reservedOf = (estimator: TokenEstimator, request: LedgerRequest, kind: TurnCallKind): number =>
  kind === 'auxiliary' ? estimator.reserveInput(request) : inputOf(estimator, request);

/** 未上报调用的本地入账：预留的输入 + 输出的文本估算（文本 + 思考 + 工具调用）。 */
const localOf = (
  estimator: TokenEstimator,
  request: LedgerRequest,
  kind: TurnCallKind,
  output: ModelOutput,
): number =>
  reservedOf(estimator, request, kind) +
  estimator.estimate(`${output.text ?? ''}${output.reasoning ?? ''}${JSON.stringify(output.toolCalls ?? [])}`);

/** 由探测请求的放行额度反推预算消耗；余量连探测请求都放不下时无法反推（undefined）。 */
const consumedOf = (budget: TurnTokenBudget, estimator: TokenEstimator, limit: number): number | undefined => {
  let available: number | undefined;
  try {
    available = budget.outputLimit(PROBE, 'finalizing');
  } catch (error) {
    assert.ok(error instanceof TokenBudgetExceededError, '预算不足必须抛 TokenBudgetExceededError');
    return undefined;
  }
  return available === undefined ? undefined : limit - available - inputOf(estimator, PROBE);
};

test('math.turnBudget.ledger：实测累计 = Σ上报；预算消耗 = Σ（上报 ?? 本地估算）且单调不减', () => {
  property('回合账本守恒', 0x7b01, 150, (random) => {
    const estimator = new TokenEstimator();
    const budget = new TurnTokenBudget(estimator);
    budget.configure(LIMIT, 0);
    let reportedSum = 0;
    let expected = 0;
    let previous = 0;
    for (let call = 0; call < 12; call += 1) {
      const request = requestOf(random);
      const kind = random.pick(KINDS);
      budget.outputLimit(request, kind);
      const total = random.int(1, 500);
      if (random.bool(0.7)) {
        // 上报的 prompt 不超过本地估算 ⇒ 校准因子恒为 1，本地口径不随序列漂移。
        const prompt = Math.min(inputOf(estimator, request), total);
        budget.record(request, { usage: { promptTokens: prompt, completionTokens: total - prompt, totalTokens: total } }, kind);
        reportedSum += total;
        expected += total;
      } else {
        const output: ModelOutput = { text: random.string(30) };
        budget.record(request, output, kind);
        expected += localOf(estimator, request, kind, output);
      }
      assert.equal(budget.measuredTokens, reportedSum, '实测累计必须逐次等于端点上报之和');
      const consumed = consumedOf(budget, estimator, LIMIT);
      assert.equal(consumed, expected, '预算消耗必须逐位等于 Σ（上报 ?? 本地估算）');
      assert.ok((consumed ?? previous) >= previous, `预算消耗不得回落：${String(previous)} → ${String(consumed)}`);
      previous = consumed ?? previous;
    }
  });
});

test('math.turnBudget.kind：用途不影响上报口径的入账', () => {
  property('用途与上报入账无关', 0x7b02, 120, (random) => {
    const seed = random.int(1, 0x7fffffff);
    /** 同一种子下走一遍全上报的序列；用途只从给定的集合里取（随机流的消耗与集合无关）。 */
    const play = (kinds: readonly TurnCallKind[]): { measured: number; consumed: number | undefined } => {
      const source = rng(seed);
      const estimator = new TokenEstimator();
      const budget = new TurnTokenBudget(estimator);
      budget.configure(LIMIT, 0);
      for (let call = 0; call < 12; call += 1) {
        const request = requestOf(source);
        const kind = source.pick(kinds);
        const total = source.int(1, 500);
        const prompt = Math.min(inputOf(estimator, request), total);
        budget.outputLimit(request, kind);
        budget.record(request, { usage: { promptTokens: prompt, completionTokens: total - prompt, totalTokens: total } }, kind);
      }
      return { measured: budget.measuredTokens, consumed: consumedOf(budget, estimator, LIMIT) };
    };
    const reference = play(['step']);
    assert.notEqual(reference.consumed, undefined, '上限足够大，消耗必须可反推');
    assert.deepEqual(play(['finalizing']), reference, '全部收尾用途的入账应与全部 step 相同');
    assert.deepEqual(play(['auxiliary']), reference, '全部辅助用途的入账应与全部 step 相同');
    assert.deepEqual(play(KINDS), reference, '混合用途的入账应与全部 step 相同');
  });
});

test('math.turnBudget.unconfigured：没配预算也如实累计实测用量，且原样放行输出上限', () => {
  property('未配预算的实测口径', 0x7b03, 80, (random) => {
    const budget = new TurnTokenBudget(new TokenEstimator());
    let reportedSum = 0;
    for (let call = 0; call < 8; call += 1) {
      const cap = random.bool(0.5) ? random.int(1, 64) : undefined;
      const request = { ...requestOf(random), ...(cap !== undefined ? { maxOutputTokens: cap } : {}) };
      assert.equal(budget.outputLimit(request, random.pick(KINDS)), cap, '没配预算 ⇒ 原样透传调用方的输出上限');
      if (random.bool(0.6)) {
        const total = random.int(1, 500);
        budget.record(request, { usage: { promptTokens: 1, completionTokens: total - 1, totalTokens: total } });
        reportedSum += total;
      }
      assert.equal(budget.measuredTokens, reportedSum);
    }
  });
});

test('math.turnBudget.ceiling：如实入账的端点击不穿上限（step 用途连同软限余量）', () => {
  property('预算上限不被击穿', 0x7b04, 120, (random) => {
    const estimator = new TokenEstimator();
    const budget = new TurnTokenBudget(estimator);
    const limit = 4_000;
    const reserve = 2_000;
    budget.configure(limit, limit - reserve);
    /** 申请放行；预算不足时核对错误类型并返回 undefined。 */
    const grant = (request: LedgerRequest, kind: TurnCallKind): number | undefined => {
      try {
        return budget.outputLimit(request, kind);
      } catch (error) {
        assert.ok(error instanceof TokenBudgetExceededError, '预算不足必须抛 TokenBudgetExceededError');
        return undefined;
      }
    };
    let consumed = 0;
    for (let call = 0; call < 30; call += 1) {
      const request = requestOf(random);
      const kind = random.pick(KINDS);
      const allowed = grant(request, kind);
      if (allowed === undefined) break;
      assert.ok(allowed > 0, '放行额度必须为正');
      // 端点如实上报：prompt 不超过账本为这次调用预留的输入，completion = 放行额度。
      const prompt = random.int(1, reservedOf(estimator, request, kind));
      budget.record(request, { usage: { promptTokens: prompt, completionTokens: allowed, totalTokens: prompt + allowed } }, kind);
      consumed += prompt + allowed;
      assert.ok(consumed + (kind === 'step' ? reserve : 0) <= limit, `入账后越过上限：消耗 ${String(consumed)} / 上限 ${String(limit)}（用途 ${kind}）`);
      const observed = consumedOf(budget, estimator, limit);
      if (observed !== undefined) assert.equal(observed, consumed, '预算消耗必须逐位等于上报之和');
      else assert.ok(limit - consumed <= inputOf(estimator, PROBE), '探测请求都放不下 ⇒ 余量确实已不足一个请求');
    }
  });
});
