/**
 * 进化控制器判据（`EvolutionControllerImpl`，L0 → L1，2026-11-08）。
 *
 * 控制器把「发现 → 门禁 → （可选）RLVR → 晋升」串成一轮闭环，铁律是**异常不影响主任务**。
 * 本套用例钉住：
 *  1. 只晋升门禁通过者，且晋升回调恰好触发一次；
 *  2. RLVR：无绿样本 / 抛异常都否决晋升（fail-closed），有绿样本才放行；
 *     `promptFor` 返回 undefined 时跳过 RLVR（按门禁结果晋升）；
 *  3. 历史失败原因回填：供给器异常按「无回填」处理，不阻断主流程；
 *  4. `evaluate` / `budgetUsed` 透传，`createEvolutionController` 同构。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { EvolutionControllerImpl } from '../../src/kernel/evolution/evolutionControllerImpl.ts';
import type {
  Candidate,
  DiscoveryEngine,
  EvolutionControllerOptions,
  EvolutionGate,
  PromotionVerdict,
} from '../../src/contracts/ports/runtime/evolution.ts';
import type { CodeCandidate } from '../../src/contracts/ports/runtime/evolution/codeCandidate.ts';
import type { RlvrSampleContext } from '../../src/contracts/ports/runtime/evolution/rlvrSampleContext.ts';

/** 造候选。 */
const candidate = (name: string): Candidate => ({
  skill: { name, description: name, instructions: name },
  source: `twist:${name}`,
});

/** 造裁决。 */
const verdict = (target: Candidate, promoted: boolean, reason = 'ok'): PromotionVerdict => ({
  candidate: target,
  promoted,
  score: 0.9,
  baselineScore: 0.5,
  safety: 'pass',
  reason,
});

/** 假发现引擎。 */
class FakeDiscovery implements DiscoveryEngine {
  public batch: Candidate[] = [];

  public nextCandidates(): Candidate[] {
    return this.batch;
  }

  public budgetUsed(): { readonly generated: number; readonly maxCandidates: number } {
    return { generated: 2, maxCandidates: 8 };
  }
}

/** 假门禁：按名字决定晋升。 */
const fakeGate = (promotedNames: readonly string[]): EvolutionGate => ({
  evaluate: async (target) => verdict(target, promotedNames.includes(target.skill.name)),
});

test('只晋升门禁通过者，晋升回调恰好触发一次', async () => {
  const discovery = new FakeDiscovery();
  discovery.batch = [candidate('good'), candidate('bad')];
  const promoted: string[] = [];
  const controller = new EvolutionControllerImpl({
    discovery,
    gate: fakeGate(['good']),
    onPromote: (target) => promoted.push(target.skill.name),
  });
  const verdicts = await controller.cycle();
  assert.deepEqual(promoted, ['good']);
  assert.equal(verdicts.length, 2);
  assert.equal(verdicts[0]?.promoted, true);
  assert.equal(verdicts[1]?.promoted, false);
});

test('RLVR：无绿样本 ⇒ 否决晋升并追加原因', async () => {
  const discovery = new FakeDiscovery();
  discovery.batch = [candidate('a')];
  const promoted: string[] = [];
  const controller = new EvolutionControllerImpl({
    discovery,
    gate: fakeGate(['a']),
    onPromote: (target) => promoted.push(target.skill.name),
    rlvr: {
      promptFor: () => 'implement it',
      loop: {
        run: async () => ({ kept: 0, best: undefined, bufferSize: 0 }),
      },
    },
  });
  const verdicts = await controller.cycle();
  assert.deepEqual(promoted, []);
  assert.equal(verdicts[0]?.promoted, false);
  assert.match(verdicts[0]?.reason ?? '', /无绿样本/u);
});

test('RLVR：抛异常 ⇒ 否决晋升（fail-closed）', async () => {
  const discovery = new FakeDiscovery();
  discovery.batch = [candidate('a')];
  const controller = new EvolutionControllerImpl({
    discovery,
    gate: fakeGate(['a']),
    rlvr: {
      promptFor: () => 'p',
      loop: {
        run: async () => {
          throw new Error('sampler down');
        },
      },
    },
  });
  const verdicts = await controller.cycle();
  assert.equal(verdicts[0]?.promoted, false);
  assert.match(verdicts[0]?.reason ?? '', /异常/u);
});

test('RLVR：有绿样本 ⇒ 晋升；promptFor 返回 undefined ⇒ 跳过 RLVR', async () => {
  const discovery = new FakeDiscovery();
  discovery.batch = [candidate('a'), candidate('skip')];
  const promoted: string[] = [];
  const best = { candidate: { id: 'c1', code: '1' } as CodeCandidate, reward: 1 };
  const controller = new EvolutionControllerImpl({
    discovery,
    gate: fakeGate(['a', 'skip']),
    onPromote: (target) => promoted.push(target.skill.name),
    rlvr: {
      promptFor: (target) => (target.skill.name === 'a' ? 'p' : undefined),
      loop: { run: async () => ({ kept: 1, best, bufferSize: 1 }) },
    },
  });
  await controller.cycle();
  assert.deepEqual(promoted.sort(), ['a', 'skip']);
});

test('失败原因回填：供给器异常按无回填处理（不阻断主流程）', async () => {
  const discovery = new FakeDiscovery();
  discovery.batch = [candidate('a')];
  const contexts: (RlvrSampleContext | undefined)[] = [];
  const options = {
    discovery,
    gate: fakeGate(['a']),
    rlvr: {
      promptFor: () => 'p',
      failureHints: () => {
        throw new Error('miner down');
      },
      loop: {
        run: async (_prompt: string, context?: RlvrSampleContext) => {
          contexts.push(context);
          return { kept: 1, best: { candidate: { id: 'c', code: 'x' } as CodeCandidate, reward: 1 }, bufferSize: 1 };
        },
      },
    },
  } as unknown as EvolutionControllerOptions;
  await new EvolutionControllerImpl(options).cycle();
  assert.equal(contexts.length, 1);
  assert.deepEqual(contexts[0], { source: 'twist:a' }, '取数失败 ⇒ 不携带 failureReasons');
});

test('evaluate / budgetUsed 透传；createEvolutionController 同构', async () => {
  const discovery = new FakeDiscovery();
  const controller = EvolutionControllerImpl.createEvolutionController({
    discovery,
    gate: fakeGate(['x']),
  });
  const produced = await controller.evaluate(candidate('x'));
  assert.equal(produced.promoted, true);
  assert.deepEqual(controller.budgetUsed(), { generated: 2, maxCandidates: 8 });
  assert.equal(controller.autoRun, false);
});
