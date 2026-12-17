/**
 * 覆盖补测：`adapters/memory/memoryExtractor.ts`（两阶段记忆蒸馏）。
 *
 * 模型与长期记忆都是内存桩（不调 LLM、不落盘）：
 * - 阶段一：事件 → transcript（user/assistant/system 收录、tool_result 默认省略、截断、空文本过滤）；
 * - 阶段二：抽取结果解析（前缀噪声 / 非数组 / 非字符串 / 空串）、maxFactsPerTurn、
 *   duplicate / supersede / distinct 三态、remember 抛错单条隔离；
 * - 游标：增量、压缩回卷按 0 重放、会话数上限淘汰。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MemoryExtractor } from '../../../../src/kernel/adapters/memory/memoryExtractor.ts';
import type {
  LongTermMemoryPort,
} from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { ModelOutput } from '../../../../src/contracts/ports/model/modelOutput.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/modelPort.ts';
import type { ModelRequest } from '../../../../src/contracts/ports/model/modelRequest.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

class SequenceModel implements ModelPort {
  public readonly name = 'sequence-model';
  public readonly requests: ModelRequest[] = [];
  private readonly responses: string[];

  public constructor(responses: readonly string[]) {
    this.responses = [...responses];
  }

  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.requests.push(request);
    return { text: this.responses.shift() ?? '[]' };
  }
}

class StubStore {
  public readonly name = 'stub-store';
  public readonly facts: MemoryFact[];
  public readonly updates: { readonly id: string; readonly expiresAt: unknown }[] = [];
  public failRemember = false;

  public constructor(initial: readonly MemoryFact[] = []) {
    this.facts = [...initial];
  }

  public all(): readonly MemoryFact[] {
    return this.facts;
  }

  public remember(fact: MemoryFact): void {
    if (this.failRemember) throw new Error('MEMORY_REJECTED');
    this.facts.push(fact);
  }

  public update(id: string, patch: { readonly expiresAt?: string | undefined }): boolean {
    this.updates.push({ id, expiresAt: patch.expiresAt });
    return true;
  }
}

const asStore = (store: StubStore): LongTermMemoryPort => store as unknown as LongTermMemoryPort;

const event = (
  type: SessionEvent['type'],
  payload: unknown,
  sessionId = 'sess',
): SessionEvent => ({
  id: `${type}-${String(Math.random())}`,
  type,
  sessionId,
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

const userText = (text: string): SessionEvent => event('user', { content: text });

const fact = (id: string, text: string): MemoryFact => ({
  id,
  text,
  importance: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  sessionId: 'sess',
  source: 'consolidated',
});

test('consolidate：默认只收录 user（拒 assistant/system 自我强化；tool_result 省略并留说明）', async () => {
  const model = new SequenceModel(['["用户偏好：用中文回答"]']);
  const store = new StubStore();
  const extractor = new MemoryExtractor(model, asStore(store));
  const added = await extractor.consolidate(
    [
      userText('hello'),
      event('assistant', { content: 'world' }),
      event('system', { content: 'sys note' }),
      event('tool_result', { output: 'TOOL SECRET' }),
      event('reasoning', { content: 'ignored' }),
      event('user', { content: 42 }),
      event('user', undefined),
      userText('   '),
    ],
    'sess',
  );
  assert.equal(added, 1);
  const prompt = String(model.requests[0]?.messages[0]?.content);
  assert.match(prompt, /hello/);
  assert.doesNotMatch(prompt, /world/);
  assert.doesNotMatch(prompt, /sys note/);
  assert.doesNotMatch(prompt, /TOOL SECRET/);
  assert.match(prompt, /1 条工具输出已按信任策略省略/);
  assert.equal(store.facts.length, 1);
  assert.equal(store.facts[0]?.trust, undefined, '默认档事实不带 untrusted');
});

test('consolidate：只有工具输出 ⇒ 不抽调取器（没有可信内容可蒸馏）', async () => {
  const model = new SequenceModel(['["不应被调用"]']);
  const extractor = new MemoryExtractor(model, asStore(new StubStore()));
  const added = await extractor.consolidate([event('tool_result', { output: 'TOOL' })], 'sess');
  assert.equal(added, 0);
  assert.equal(model.requests.length, 0);
});

test('consolidate：includeToolOutput ⇒ 并入输出并标 untrusted；transcript 截断到上限', async () => {
  const model = new SequenceModel(['["记住了工具输出里的事实"]']);
  const store = new StubStore();
  const extractor = new MemoryExtractor(model, asStore(store), {
    includeToolOutput: true,
    maxTranscriptChars: 5,
  });
  await extractor.consolidate(
    [userText('abcdefgh'), event('tool_result', { output: 'TOOL' })],
    'sess',
  );
  const prompt = String(model.requests[0]?.messages[0]?.content);
  assert.match(prompt, /abcde/);
  assert.doesNotMatch(prompt, /fgh/);
  assert.doesNotMatch(prompt, /已按信任策略省略/);
  assert.equal(store.facts[0]?.trust, 'untrusted');
});

test('阶段二：解析带前后噪声的 JSON 数组；非字符串/空白项被过滤', async () => {
  const model = new SequenceModel([
    '好的，结果如下：["  事实 A  ", 42, "   ", "事实 B"] 以上。',
  ]);
  const store = new StubStore();
  const extractor = new MemoryExtractor(model, asStore(store));
  const added = await extractor.consolidate([userText('x')], 'sess');
  assert.equal(added, 2);
  assert.deepEqual(
    store.facts.map((entry) => entry.text),
    ['事实 A', '事实 B'],
  );
});

test('阶段二：解析失败 / 非数组 / 只有括号的畸形输出 ⇒ 0 条（不抛错）', async () => {
  for (const response of ['', 'no json here', '{"a":1}', '[1,2,3]', '[] trailing', '[invalid]', ']x[']) {
    const model = new SequenceModel([response]);
    const store = new StubStore();
    const extractor = new MemoryExtractor(model, asStore(store));
    assert.equal(await extractor.consolidate([userText('x')], 'sess'), 0, response);
  }
});

test('阶段一：模型未返回 text 字段 ⇒ 按空串解析（0 条，不抛错）', async () => {
  const model: ModelPort = { name: 'no-text', generate: async () => ({}) };
  const extractor = new MemoryExtractor(model, asStore(new StubStore()));
  assert.equal(await extractor.consolidate([userText('x')], 'sess'), 0);
});

test('transcript：includeToolOutput 下 tool_result.output 非字符串 ⇒ 当作无文本', async () => {
  const model = new SequenceModel(['["事实"]']);
  const store = new StubStore();
  const extractor = new MemoryExtractor(model, asStore(store), { includeToolOutput: true });
  await extractor.consolidate(
    [userText('user text'), event('tool_result', { output: 42 })],
    'sess',
  );
  assert.equal(store.facts.length, 1);
  assert.doesNotMatch(String(model.requests[0]?.messages[0]?.content), /42/);
});

test('归一化为空的事实被跳过；maxFactsPerTurn 在达到上限后停止', async () => {
  const model = new SequenceModel(['["!!!", "事实一", "事实二"]']);
  const store = new StubStore();
  const limited = new MemoryExtractor(model, asStore(store), { maxFactsPerTurn: 1 });
  assert.equal(await limited.consolidate([userText('x')], 'sess'), 1);
  assert.deepEqual(
    store.facts.map((entry) => entry.text),
    ['事实一'],
  );
});

test('三态：supersede（骨架同、值不同）⇒ 旧事实置 expiresAt；新事实入库', async () => {
  const model = new SequenceModel(['["沙箱默认档是 restricted"]']);
  const store = new StubStore([fact('old', '沙箱默认档是 policy')]);
  const extractor = new MemoryExtractor(model, asStore(store), {
    now: () => Date.parse('2026-02-03T04:05:06.000Z'),
  });
  const added = await extractor.consolidate([userText('x')], 'sess');
  assert.equal(added, 1);
  assert.equal(store.facts.length, 2);
  assert.deepEqual(store.updates, [
    { id: 'old', expiresAt: '2026-02-03T04:05:06.000Z' },
  ]);
  assert.equal(store.facts[1]?.text, '沙箱默认档是 restricted');
  assert.equal(store.facts[1]?.createdAt, '2026-02-03T04:05:06.000Z');
});

test('三态：与既有事实逐字重复 ⇒ duplicate 不入库', async () => {
  const model = new SequenceModel(['["项目用 pnpm 管理依赖"]']);
  const store = new StubStore([fact('old', '项目用 pnpm 管理依赖')]);
  const extractor = new MemoryExtractor(model, asStore(store));
  assert.equal(await extractor.consolidate([userText('x')], 'sess'), 0);
  assert.equal(store.facts.length, 1);
  assert.equal(store.updates.length, 0);
});

test('三态：纯英文（骨架为空）按值位判等；值位缺失时高度重合即 duplicate', async () => {
  const english = new SequenceModel(['["use npm please", "use pnpm please"]']);
  const englishStore = new StubStore([fact('old', 'use pnpm please')]);
  const englishExtractor = new MemoryExtractor(english, asStore(englishStore));
  assert.equal(
    await englishExtractor.consolidate([userText('x')], 'sess'),
    1,
    '值不同 ⇒ distinct 入库；与既有值相同的重复项跳过',
  );

  const chinese = new SequenceModel(['["记住用户偏好"]']);
  const chineseStore = new StubStore([fact('old', '记住用户偏好')]);
  const chineseExtractor = new MemoryExtractor(chinese, asStore(chineseStore));
  assert.equal(await chineseExtractor.consolidate([userText('x')], 'sess'), 0);
});

test('三态：骨架差异过大 ⇒ distinct（两条都留，不臆断冲突）', async () => {
  const model = new SequenceModel(['["完全不同乙"]']);
  const store = new StubStore([fact('old', '中文甲')]);
  const extractor = new MemoryExtractor(model, asStore(store));
  assert.equal(await extractor.consolidate([userText('x')], 'sess'), 1);
  assert.equal(store.updates.length, 0);
});

test('remember 抛治理拒绝 ⇒ 只丢这一条并继续处理后续（游标照常前移）', async () => {
  const model = new SequenceModel(['["事实 alpha", "事实 beta"]']);
  const store = new StubStore();
  store.failRemember = true;
  const extractor = new MemoryExtractor(model, asStore(store));
  assert.equal(await extractor.consolidate([userText('x')], 'sess'), 0);
  assert.equal(store.facts.length, 0);

  // 第二次调用（同一事件序列）游标已前移 ⇒ 不再重复抽取。
  assert.equal(await extractor.consolidate([userText('x')], 'sess'), 0);
  assert.equal(model.requests.length, 1);
});

test('游标：增量蒸馏；事件回卷（数组变短）按 0 重放；无新增不调模型', async () => {
  const model = new SequenceModel(['["事实一"]', '["事实二"]']);
  const store = new StubStore();
  const extractor = new MemoryExtractor(model, asStore(store));
  const first = [userText('a')];
  assert.equal(await extractor.consolidate(first, 'sess'), 1);
  assert.equal(await extractor.consolidate(first, 'sess'), 0);
  assert.equal(model.requests.length, 1);

  // 会话继续增长：只蒸馏新增事件。
  const grown = [userText('a'), userText('b')];
  assert.equal(await extractor.consolidate(grown, 'sess'), 1);
  assert.equal(model.requests.length, 2);

  // 压缩/回卷：事件数组比游标短 ⇒ 游标按 0 重放（去重交给阶段二）。
  assert.equal(await extractor.consolidate([], 'sess'), 0);
});

test('游标按会话分桶（一个会话的进度不影响另一个会话）', async () => {
  const model = new SequenceModel(['["A 事实"]', '["B 事实"]']);
  const store = new StubStore();
  const extractor = new MemoryExtractor(model, asStore(store));
  await extractor.consolidate([userText('a')], 'session-a');
  await extractor.consolidate([userText('b')], 'session-b');
  assert.equal(model.requests.length, 2);
});

test('游标上限：超过 512 个会话时淘汰最早登记者（不无界增长）', async () => {
  const model = new SequenceModel([]);
  const store = new StubStore();
  const extractor = new MemoryExtractor(model, asStore(store));
  for (let index = 0; index < 515; index += 1) {
    assert.equal(await extractor.consolidate([], `session-${String(index)}`), 0);
  }
  // 淘汰的是最早的会话：它重新出现时从 0 重放（事件 1 条 ⇒ 会调一次模型）。
  const retryModel = new SequenceModel(['["重新蒸馏"]']);
  const retryStore = new StubStore();
  const retry = new MemoryExtractor(retryModel, asStore(retryStore));
  for (let index = 0; index < 515; index += 1) {
    await retry.consolidate([], `session-${String(index)}`);
  }
  assert.equal(await retry.consolidate([userText('again')], 'session-0'), 1);
});
