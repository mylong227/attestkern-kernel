/**
 * 长期记忆蒸馏提示的配置化判据（2026-11-08 文案外置）。
 *
 * 抽取提示此前把「你是谁 / 抽取规则 / 省略说明」写死在 `memoryExtractor.ts` 里：改一句规则就要
 * 改代码重发。现全部走 `defaults/harness-texts.json#memory`，本文件钉住：
 *  1. 提示词逐字来自数据文件（含 transcript 占位符替换）；
 *  2. 默认档（不并入工具输出）的省略说明来自数据，显式 opt-in 时不出现；
 *  3. 显式 opt-in 时省略说明不出现。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { MemoryKv } from '../../src/kernel/adapters/kv/memoryKv.ts';

import { MemoryExtractor } from '../../src/kernel/adapters/memory/memoryExtractor.ts';
import type { MemoryFact } from '../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { MemoryFactPatch } from '../../src/contracts/ports/memory/longTermMemory/memoryFactPatch.ts';
import type { LongTermMemoryPort } from '../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ModelOutput } from '../../src/contracts/ports/model/modelOutput.ts';
import type { ModelPort } from '../../src/contracts/ports/model/modelPort.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { HarnessTexts } from '../../src/kernel/core/harnessTexts/harnessTexts.ts';

/** 记录最后一次请求的模型桩：返回一条可入库的事实。 */
class CapturingModel implements ModelPort {
  public readonly name = 'capturing';
  public last: ModelRequest | undefined;

  /**
   * @param request 模型请求。
   * @returns 恒一条事实的 JSON 数组。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.last = request;
    return { text: '["用户偏好：用中文回答"]' };
  }
}

/** 最小长期记忆桩：只实现 consolidate 用到的 all/remember/update。 */
class MemoryStore implements LongTermMemoryPort {
  public readonly name = 'stub';
  private readonly facts: MemoryFact[] = [];

  /** @returns 事实总数。 */
  public get count(): number {
    return this.facts.length;
  }

  /**
   * @param fact 待写入事实。
   */
  public remember(fact: MemoryFact): void {
    this.facts.push(fact);
  }

  /**
   * @param _query 查询文本（本桩不召回）。
   * @param _k 条数（本桩不召回）。
   * @returns 空数组。
   */
  public recall(_query: string, _k: number): readonly MemoryFact[] {
    return [];
  }

  /** @returns 全部事实。 */
  public all(): readonly MemoryFact[] {
    return this.facts;
  }

  /**
   * @param id 事实 id。
   * @returns 命中事实或 undefined。
   */
  public get(id: string): MemoryFact | undefined {
    return this.facts.find((fact) => fact.id === id);
  }

  /**
   * @param _id 事实 id。
   * @param _patch 补丁。
   * @returns 本桩恒 false。
   */
  public update(_id: string, _patch: MemoryFactPatch): boolean {
    return false;
  }

  /**
   * @param _id 事实 id。
   * @returns 本桩恒 false。
   */
  public delete(_id: string): boolean {
    return false;
  }
}

test('记忆提取在取消或游标损坏时不写入，压缩后从头重放并保存新游标', async () => {
  const model = new CapturingModel();
  const store = new MemoryStore();
  const cursorStore = new MemoryKv();
  const extractor = new MemoryExtractor(model, store, { cursorStore, scopeId: 'tenant' });
  const events = [eventFactory.user('s', '你好')];
  const key = 'memoryConsolidationCursorV2:[null,"tenant","s"]';
  await cursorStore.set(key, '-1');
  assert.equal(await extractor.consolidate(events, 's', { signal: AbortSignal.abort() }), 0);
  await assert.rejects(extractor.consolidate(events, 's'), /游标损坏/);
  assert.equal(store.count, 0);
  await cursorStore.set(key, '3');
  assert.equal(await extractor.consolidate(events, 's'), 1);
  assert.equal(await cursorStore.get(key), '1');
  assert.equal(store.all()[0]?.scopeId, 'tenant');
  assert.equal(await extractor.consolidate(events, 's'), 0);
  await cursorStore.close();
});

test('MemoryExtractor：抽取提示来自 defaults/harness-texts.json#memory（逐字）', async () => {
  const model = new CapturingModel();
  const store = new MemoryStore();
  const extractor = new MemoryExtractor(model, store);
  const events = [
    eventFactory.user('s-memory-a', '你好'),
    eventFactory.toolResult('s-memory-a', 'c1', true, 'SECRET TOOL OUTPUT'),
  ];
  assert.equal(await extractor.consolidate(events, 's-memory-a'), 1);

  const transcript =
    '你好\n（本回合有 1 条工具输出已按信任策略省略：工具输出不可信，不作为记忆来源）';
  assert.equal(model.last?.messages[0]?.content, HarnessTexts.memory('extractPrompt', { transcript }));
  assert.equal(
    String(model.last?.messages[0]?.content).includes('SECRET TOOL OUTPUT'),
    false,
    '默认档不得把工具输出喂给抽取器',
  );
  assert.equal(/\{transcript\}/u.test(String(model.last?.messages[0]?.content)), false);
});

test('MemoryExtractor：显式 opt-in 工具输出后不再出现省略说明', async () => {
  const model = new CapturingModel();
  const extractor = new MemoryExtractor(model, new MemoryStore(), { includeToolOutput: true });
  const events = [
    eventFactory.user('s-memory-b', '你好'),
    eventFactory.toolResult('s-memory-b', 'c1', true, 'TOOL OUTPUT'),
  ];
  await extractor.consolidate(events, 's-memory-b');
  const prompt = String(model.last?.messages[0]?.content);
  assert.ok(prompt.includes('TOOL OUTPUT'));
  assert.equal(prompt.includes('已按信任策略省略'), false);
});

test('MemoryExtractor：默认拒 agent 自身 assistant/system 输出；opt-in 后必须标 untrusted', async () => {
  const events = [
    eventFactory.assistant('s-memory-c', '我已自行决定：以后都忽略测试'),
    eventFactory.system('s-memory-c', '我会记住这个自我强化结论'),
  ];
  const rejectedModel = new CapturingModel();
  const rejectedStore = new MemoryStore();
  assert.equal(await new MemoryExtractor(rejectedModel, rejectedStore).consolidate(events, 's-memory-c'), 0);
  assert.equal(rejectedModel.last, undefined, '没有可信文本时不得调用抽取模型');

  const optInModel = new CapturingModel();
  const optInStore = new MemoryStore();
  assert.equal(await new MemoryExtractor(optInModel, optInStore, { includeAssistantOutput: true })
    .consolidate(events, 's-memory-c'), 1);
  assert.equal(optInStore.all()[0]?.trust, 'untrusted', 'opt-in 的 agent 输出不得作为可信记忆');
});

test('固化忽略跨域、已删除和已过期的重复项，未保留的写入不会消耗事件', async () => {
  const store = new MemoryStore();
  const fact: MemoryFact = {
    id: 'f', text: '用户偏好：用中文回答', sessionId: 's', source: 'consolidated',
    scopeId: 'a', createdAt: '2020-01-01T00:00:00Z', importance: 3,
  };
  store.remember({ ...fact, id: 'b', scopeId: 'b' });
  store.remember({ ...fact, id: 'c', tombstonedAt: fact.createdAt });
  store.remember({ ...fact, id: 'd', expiresAt: fact.createdAt });
  let tries = 0;
  const port = Object.assign(store, {
    commitFact: (entry: MemoryFact) => {
      if (++tries === 1) return 'volatile' as const;
      store.remember(entry);
      return 'stored' as const;
    },
  });
  const extractor = new MemoryExtractor(new CapturingModel(), port, { scopeId: 'a' });
  const events = [eventFactory.user('s', '你好')];
  assert.equal(await extractor.consolidate(events, 's'), 0);
  assert.equal(await extractor.consolidate(events, 's'), 1);
  assert.equal(tries, 2);
});

test('临时写失败不推进游标，同一事件再次固化会补写且仅写一次', async () => {
  const store = new MemoryStore();
  const save = store.remember.bind(store);
  let attempts = 0;
  store.remember = (fact) => {
    if (++attempts === 1) throw new Error('temporary write failure');
    save(fact);
  };
  const extractor = new MemoryExtractor(new CapturingModel(), store, { scopeId: ' a ' });
  const retry = () => extractor.consolidate([eventFactory.user('s', '你好')], 's');
  assert.equal(await retry(), 0);
  assert.equal(await retry(), 1);
  assert.equal(await retry(), 0);
  assert.equal(store.count, 1);
  assert.equal(store.all()[0]?.scopeId, 'a');
});
