/**
 * M118 配置错误自愈的回归（R20 好用收口轮）。
 *
 * 被改的形态（双线审计 P1-3 / P2-2 / P2-7）：
 * ① 未知键报错**没有近似键建议**——typo 用户只能对着 52 项清单人眼比对；
 * ② 合法键出口文案指向**不存在的** `attestkern.json.example`（内核仓无此文件，指鹿为马）；
 * ③ `VALID_STRATEGIES` 在 configBuilder 内联手写第二份（与 contracts RouterStrategy 7 值重复，
 *   「同类逻辑第二份」信号）；modelRouter 静默覆盖显式 model 无任何告警；
 * ④ `turnCostEnvelopeUsd` 程序面/白名单/信任闸三层在位、文件面契约缺字段（类型缺口）。
 *
 * 本测试钉住五件事（判据 `m118-config-selfheal`）：
 * Ⅰ did-you-mean：编辑距离 ≤2 的最接近键随报错给出；无近似时不画蛇添足；
 * Ⅱ 报错出口改指机读 `ConfigError.knownConfigKeys()`，不再指 example 文件；
 * Ⅲ ROUTER_STRATEGIES 与类型联合双向一致（7 值逐值核对）；
 * Ⅳ buildRouter 接受全部合法策略、拒绝非法策略（消费点真用清单）；
 * Ⅴ FileConfig 补 turnCostEnvelopeUsd：文件面归一化放行 + ConfigFactory 透传进 ResolvedConfig。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from '../../src/kernel/config/configError.ts';
import { ConfigBuilder } from '../../src/kernel/config/configBuilder.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { ROUTER_STRATEGIES } from '../../src/contracts/ports/model/routerStrategy.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { ModelRouter } from '../../src/kernel/adapters/model/modelRouter.ts';

/** 仓库外空工作区（配置装配最少依赖）。 */
const WS_ROOT = mkdtempSync(join(tmpdir(), 'attestkern-selfheal-'));

test('m118-config-selfheal: did-you-mean 给出编辑距离 ≤2 的最接近合法键', () => {
  // 'modle' → 'model'（换位 = 距离 2）。
  assert.throws(
    () => ConfigError.normalizeConfig({ modle: new MockModel() } as never),
    (error: Error) => error.message.includes('想写的是「model」'),
  );
  // review-r20 P0-1 钉板：真距 3 的键**不给建议**（DP 删除/插入分支的 +1 任一丢失都会塌缩成 0——
  // 'modelRoutersss' 距 modelRouter 恰 3，距 model 为 7；塌缩实现会给出错误建议）。
  assert.throws(
    () => ConfigError.normalizeConfig({ modelRoutersss: 1 } as never),
    (error: Error) => !error.message.includes('想写的是'),
  );
  // 远键不给建议（不画蛇添足）。
  assert.throws(
    () => ConfigError.normalizeConfig({ zzzzzz: 1 } as never),
    (error: Error) => !error.message.includes('想写的是'),
  );
});

test('m118-config-selfheal: 合法键出口改指机读 knownConfigKeys()，不再指不存在的 example 文件', () => {
  assert.throws(
    () => ConfigError.normalizeConfig({ zzzzzz: 1 } as never),
    (error: Error) => error.message.includes('knownConfigKeys()') && !error.message.includes('attestkern.json.example'),
  );
  // 机读出口本身在位且升序（单一真源）。
  const keys = ConfigError.knownConfigKeys();
  assert.ok(keys.length >= 50);
  assert.deepEqual(keys, [...keys].sort());
});

test('m118-config-selfheal: ROUTER_STRATEGIES 与类型联合双向一致（7 值逐值核对）', () => {
  const expected = ['least-cost', 'round-robin', 'by-task', 'by-context', 'by-role', 'health-fallback', 'ucb1'];
  assert.deepEqual([...ROUTER_STRATEGIES], expected);
});

test('m118-config-selfheal: buildRouter 接受全部合法策略、拒绝非法策略（清单真被消费）', () => {
  const builder = new ConfigBuilder();
  for (const strategy of ROUTER_STRATEGIES) {
    const port = builder.buildRouter({ strategy, entries: [{ model: 'm', adapter: 'mock' }] });
    assert.ok(port instanceof ModelRouter);
  }
  assert.throws(
    () => builder.buildRouter({ strategy: 'nope', entries: [{ model: 'm', adapter: 'mock' }] } as never),
    (error: Error) => error.message.includes('nope') && error.message.includes('ucb1'),
  );
});

test('m118-config-selfheal: FileConfig 补 turnCostEnvelopeUsd——文件面归一化放行 + 透传 ResolvedConfig', () => {
  const normalized = ConfigError.normalizeConfig({ turnCostEnvelopeUsd: 1.5 } as never);
  assert.equal(normalized.turnCostEnvelopeUsd, 1.5);
  const resolved = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 2,
    model: new MockModel(),
    storage: new MemoryStorage(),
    turnCostEnvelopeUsd: 2.5,
  });
  assert.equal(resolved.turnCostEnvelopeUsd, 2.5);
});
