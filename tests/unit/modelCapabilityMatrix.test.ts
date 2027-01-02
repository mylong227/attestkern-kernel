/**
 * 模型能力矩阵与派发前门禁（EX-01 步骤 1 / 4）。
 *
 * - 编解码器基线每格有证据或有原因；模型版本缺省 unknown，不跨模型继承；
 * - 带证据的状态缺证据即拒绝（fail-closed），声明不得冒充验证；
 * - 门禁只在**已知不支持**时拒绝，并点名模型、缺项、修复方式；声明只填补 unknown；
 * - 路由候选说明与 NOT_SUPPORTED 文案可读；替代模型须满足同一能力要求才可改路由。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ModelCapabilityExplainer } from '../../src/kernel/adapters/model/capability/modelCapabilityExplainer.ts';
import { ModelCapabilityGate } from '../../src/kernel/adapters/model/capability/modelCapabilityGate.ts';
import { MODEL_CODEC_CAPABILITIES } from '../../src/kernel/adapters/model/capability/modelCodecCapabilities.ts';
import { ModelCapabilityMatrix } from '../../src/kernel/adapters/model/capability/modelCapabilityMatrix.ts';
import { MODEL_CAPABILITY_RECORDS } from '../../src/kernel/adapters/model/capability/modelCapabilityRecords.ts';
import { ModelRequirementAxes } from '../../src/kernel/adapters/model/capability/modelRequirementAxes.ts';
import { BudgetedModel } from '../../src/kernel/adapters/model/budgetedModel.ts';
import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';
import { ModelRouteCandidates } from '../../src/kernel/adapters/model/modelRouteCandidates.ts';
import { createModelAdapterRegistry } from '../../src/kernel/adapters/model/modelAdapterRegistry.ts';
import { ModelRouter } from '../../src/kernel/adapters/model/modelRouter.ts';
import { ModelPreflightError } from '../../src/kernel/adapters/model/modelPreflightError.ts';
import { RoutePricing } from '../../src/kernel/adapters/model/routePricing.ts';
import { ConfigBuilder } from '../../src/kernel/config/configBuilder.ts';
import type { ProviderPresetConfig } from '../../src/contracts/ports/config/providerPresetConfig.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { BudgetExceededError } from '../../src/contracts/errors/budgetExceededError.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { MODEL_CAPABILITY_AXES } from '../../src/contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityAxis } from '../../src/contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityCell } from '../../src/contracts/ports/model/capability/modelCapabilityCell.ts';
import type { ModelCapabilityKey } from '../../src/contracts/ports/model/capability/modelCapabilityKey.ts';
import type { ModelCapabilityRecord } from '../../src/contracts/ports/model/capability/modelCapabilityRecord.ts';
import { MODEL_CAPABILITY_STATUSES } from '../../src/contracts/ports/model/capability/modelCapabilityStatus.ts';
import { MODEL_ENDPOINTS } from '../../src/contracts/ports/model/capability/modelEndpoint.ts';
import { MODEL_ADAPTER_IDS } from '../../src/contracts/ports/model/modelAdapterId/modelAdapterIds.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { RouterEntry } from '../../src/contracts/ports/model/routerEntry.ts';

const openAi = (model: string): ModelCapabilityKey => ({ adapter: 'openai', endpoint: 'chat/completions', model });
const request = (extra: Partial<ModelRequest> = {}): ModelRequest => ({ messages: [{ role: 'user', content: 'hi' }], tools: [], ...extra });
const IMAGE = { data: 'AAA', mediaType: 'image/png' } as const;
const withImage = request({ messages: [{ role: 'user', content: '看图', images: [IMAGE] }] });
const PRESET: ProviderPresetConfig = {
  id: 'probe', label: 'Probe', adapter: 'openai', baseUrl: 'http://127.0.0.1:1',
  defaultModel: 'probe-v1', needsKey: false, models: ['probe-v1'],
};

const counting = (answer: ModelOutput = { text: 'ok' }) => {
  const calls: ModelRequest[] = [];
  const inner: ModelPort = { name: 'inner', generate: async (req) => { calls.push(req); return answer; } };
  return { inner, calls };
};

const record = (key: ModelCapabilityKey, axis: ModelCapabilityAxis, cell: ModelCapabilityCell): ModelCapabilityRecord =>
  ({ adapter: key.adapter, endpoint: key.endpoint, ...(key.provider === undefined ? {} : { provider: key.provider }), model: key.model, cells: { [axis]: cell } });

const verified = (test: string): ModelCapabilityCell => ({ status: 'real-verified', evidence: { test, at: '2027-01-02' } });

test('编解码器基线：每格有证据或有原因，不出现声明 / 真实验证，maxContext 留空', () => {
  const matrix = new ModelCapabilityMatrix();
  assert.deepEqual(Object.keys(MODEL_CODEC_CAPABILITIES).sort(), [...MODEL_ADAPTER_IDS].sort(), '内置适配器逐项登记');
  for (const adapter of MODEL_ADAPTER_IDS) {
    const row = matrix.codecRow(adapter);
    assert.equal(row.key.endpoint, MODEL_ENDPOINTS[adapter]);
    assert.equal(row.cells.maxContext?.status, 'unknown', `${adapter} 的上下文窗口编解码器无从得知`);
    for (const axis of MODEL_CAPABILITY_AXES) {
      const cell = row.cells[axis] ?? { status: 'unknown' };
      assert.ok(MODEL_CAPABILITY_STATUSES.includes(cell.status));
      if (cell.status === 'controlled-pass') {
        assert.ok(cell.evidence?.test && /^\d{4}-\d{2}-\d{2}$/u.test(cell.evidence.at), `${adapter}.${axis} 受控通过必须带用例与日期`);
      }
      if (cell.status === 'unsupported') assert.ok(cell.note, `${adapter}.${axis} 不支持必须说明原因`);
      assert.notEqual(cell.status, 'declared', `${adapter}.${axis} 编解码器层不得出现 declared`);
      assert.notEqual(cell.status, 'real-verified', `${adapter}.${axis} 编解码器层不得出现 real-verified`);
    }
  }
  assert.equal(matrix.codecRow('openai').cells.images.status, 'controlled-pass');
  assert.equal(matrix.codecRow('responses').cells.images.status, 'unsupported');
  assert.equal(matrix.codecRow('responses').cells.files.status, 'unsupported');
  assert.equal(matrix.codecRow('llamacpp').cells.files.status, 'unsupported');
  assert.equal(matrix.codecRow('openai').cells.cacheWrite.status, 'unsupported');
  assert.equal(matrix.codecRow('anthropic').cells.cacheWrite.status, 'controlled-pass');
  assert.equal(matrix.codecRow('mock').cells.streaming.status, 'unsupported');
});

test('模型版本缺省 unknown：同协议其它模型的证据不得填补；登记后才可见', () => {
  const empty = new ModelCapabilityMatrix();
  const gptX = empty.row(openAi('gpt-x'));
  assert.equal(gptX.cells.tools.status, 'unknown');
  assert.match(gptX.cells.tools.note ?? '', /编解码器层受控测试通过/u, '如实露出编解码器层证据，但不冒充模型级证据');
  assert.equal(gptX.cells.images.status, 'unknown');
  const matrix = empty.with(record(openAi('gpt-x'), 'tools', verified('probe:gpt-x:tools')));
  assert.equal(matrix.row(openAi('gpt-x')).cells.tools.status, 'real-verified');
  assert.equal(matrix.row(openAi('gpt-x')).cells.images.status, 'unknown', '只登记的轴变化');
  assert.equal(matrix.row(openAi('gpt-y')).cells.tools.status, 'unknown', '同协议其它模型仍是 unknown');
  assert.equal(empty.row(openAi('gpt-x')).cells.tools.status, 'unknown', 'with 返回新实例，原矩阵不变');
  assert.deepEqual(matrix.registered().map((r) => r.model), ['gpt-x']);
});

test('提供商是标识的一部分：带提供商的记录不匹配其它提供商，通配记录匹配全部', () => {
  const deepseek = { ...openAi('deepseek-v4'), provider: 'deepseek' };
  const matrix = new ModelCapabilityMatrix([
    record(deepseek, 'cacheRead', verified('probe:deepseek:cache')),
    record(openAi('shared'), 'usage', verified('probe:shared:usage')),
  ]);
  assert.equal(matrix.row(deepseek).cells.cacheRead.status, 'real-verified');
  assert.equal(matrix.row({ ...openAi('deepseek-v4'), provider: 'other' }).cells.cacheRead.status, 'unknown');
  assert.equal(matrix.row({ ...openAi('shared'), provider: 'moonshot' }).cells.usage.status, 'real-verified');
});

test('编解码器 unsupported 压过任何模型记录', () => {
  const responses = { adapter: 'responses', endpoint: 'responses', model: 'gpt-x' } as const;
  const matrix = new ModelCapabilityMatrix([record(responses, 'images', verified('probe:wrong'))]);
  assert.equal(matrix.row(responses).cells.images.status, 'unsupported');
});

test('演示适配器：随包记录让 mock 的文本 / 工具 / 两档结构化输出为受控通过', () => {
  const row = new ModelCapabilityMatrix(MODEL_CAPABILITY_RECORDS).row({ adapter: 'mock', endpoint: 'mock', model: 'mock' });
  assert.equal(row.cells.text.status, 'controlled-pass');
  assert.equal(row.cells.tools.status, 'controlled-pass');
  assert.equal(row.cells.jsonObject.status, 'controlled-pass');
  assert.equal(row.cells.streaming.status, 'unsupported');
  assert.equal(row.cells.usage.status, 'unsupported');
});

test('记录校验 fail-closed：通过状态缺证据、声明带证据、未知轴、非 mock 通配、非法日期', () => {
  const cases: readonly [string, ModelCapabilityRecord][] = [
    ['controlled-pass 缺证据', record(openAi('m'), 'tools', { status: 'controlled-pass' })],
    ['real-verified 缺日期', record(openAi('m'), 'tools', { status: 'real-verified', evidence: { test: 't', at: 'yesterday' } })],
    ['real-verified 缺用例', record(openAi('m'), 'tools', { status: 'real-verified', evidence: { test: ' ', at: '2027-01-02' } })],
    ['declared 带证据', record(openAi('m'), 'tools', { status: 'declared', evidence: { test: 't', at: '2027-01-02' } })],
    ['unknown 带证据', record(openAi('m'), 'tools', { status: 'unknown', evidence: { test: 't', at: '2027-01-02' } })],
    ['未知轴', { ...record(openAi('m'), 'tools', verified('t')), cells: { teleport: { status: 'unknown' } } } as unknown as ModelCapabilityRecord],
    ['非 mock 通配模型', record(openAi('*'), 'tools', verified('t'))],
    ['非法状态', record(openAi('m'), 'tools', { status: 'probably' as unknown as 'declared' })],
    ['空模型名', record(openAi(' '), 'tools', verified('t'))],
  ];
  for (const [name, rec] of cases) {
    assert.throws(() => new ModelCapabilityMatrix([rec]), (error: unknown) => error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR, name);
  }
});

test('请求 → 必需能力轴：工具规格 / 工具历史 / 结构化输出 / 图像 / 文件', () => {
  assert.deepEqual(ModelRequirementAxes.of(request()), []);
  assert.deepEqual(ModelRequirementAxes.of(request({ tools: [{ name: 'read', description: '', parameters: {} }] })), ['tools']);
  assert.deepEqual(ModelRequirementAxes.of(request({ messages: [{ role: 'tool', content: 'x', toolCallId: 'c' }] })), ['tools']);
  assert.deepEqual(ModelRequirementAxes.of(request({ messages: [{ role: 'assistant', content: '', toolCalls: [{ id: 'c', name: 'read', arguments: {} }] }] })), ['tools']);
  assert.deepEqual(ModelRequirementAxes.of(request({ responseFormat: { kind: 'json-object' } })), ['jsonObject']);
  assert.deepEqual(ModelRequirementAxes.of(request({ responseFormat: { kind: 'text' } })), []);
  assert.deepEqual(ModelRequirementAxes.of(withImage), ['images']);
  assert.deepEqual(ModelRequirementAxes.routeOf(request({ responseFormat: { kind: 'json-object' } })), ['json-object']);
  assert.deepEqual(ModelRequirementAxes.routeOf(withImage), ['images']);
  assert.deepEqual(ModelRequirementAxes.fromRoute(['tools', 'json-schema'], 8_000), ['tools', 'jsonSchema', 'maxContext']);
  assert.deepEqual(ModelRequirementAxes.fromRoute(undefined, undefined), []);
});

test('门禁：已知不支持的必需能力在派发前拒绝，点名模型 / 缺项 / 修复；inner 未被调用', async () => {
  const { inner, calls } = counting();
  const gate = new ModelCapabilityGate(inner, { adapter: 'responses', endpoint: 'responses', provider: 'openai', model: 'gpt-x' },
    new ModelCapabilityMatrix());
  await assert.rejects(gate.generate(withImage), (error: unknown) => {
    assert.ok(error instanceof ModelPreflightError, '未进入传输的拒绝必须是 preflight 形态');
    assert.equal(error.code, ErrorCode.NOT_SUPPORTED);
    assert.equal(error.attempts, 0);
    assert.equal(error.retryable, false);
    assert.match(error.message, /"gpt-x"（responses \/ responses，提供商 openai）/u);
    assert.match(error.message, /缺少必需能力：images/u);
    assert.match(error.message, /去掉图像附件/u);
    return true;
  });
  assert.deepEqual(calls, []);
  // unknown 不阻断：同一模型对工具请求照常派发。
  await gate.generate(request({ tools: [{ name: 'read', description: '', parameters: {} }] }));
  assert.equal(calls.length, 1);
});

test('门禁：部署方声明只填补 unknown，不覆盖 unsupported；流式同样经过门禁', async () => {
  const { inner, calls } = counting();
  const stream = async (req: ModelRequest): Promise<ModelOutput> => { calls.push(req); return { text: 'ok' }; };
  const streamed: ModelPort = { name: 'inner', generate: inner.generate, stream };
  const gate = new ModelCapabilityGate(streamed, openAi('gpt-x'), new ModelCapabilityMatrix(), ['tools', 'images']);
  assert.equal(gate.row.cells.tools.status, 'declared');
  assert.equal(gate.row.cells.tools.evidence, undefined, '声明不是验证');
  assert.equal(gate.row.cells.usage.status, 'unknown', '未声明的轴保持 unknown');
  await gate.generate(request({ tools: [{ name: 'read', description: '', parameters: {} }] }));
  await gate.stream!(withImage, { onText: () => undefined });
  assert.equal(calls.length, 2);
  const responses = new ModelCapabilityGate(streamed, { adapter: 'responses', endpoint: 'responses', model: 'gpt-x' },
    new ModelCapabilityMatrix(), ['images']);
  assert.equal(responses.row.cells.images.status, 'unsupported', '声明救不回编解码器承载不了的能力');
  await assert.rejects(responses.stream!(withImage, { onText: () => undefined }), { code: ErrorCode.NOT_SUPPORTED });
  assert.equal(calls.length, 2);
});

test('门禁：没有流式的适配器不暴露 stream；计费型号透传给预算层', async () => {
  const { inner } = counting();
  const plain = new ModelCapabilityGate(inner, openAi('m'), new ModelCapabilityMatrix());
  assert.equal(plain.stream, undefined);
  const billed = new ModelCapabilityGate({ name: 'gemini', generate: inner.generate, get billingModel() { return 'gemini-2.5-pro'; } } as ModelPort,
    { adapter: 'gemini', endpoint: 'generateContent', model: 'models/x' }, new ModelCapabilityMatrix());
  assert.equal(billed.billingModel, 'gemini-2.5-pro');
  assert.equal(billed.name, 'gemini');
});

test('注册表：create 是唯一构造入口，端口带门禁与矩阵标识；capabilityRow 与之一致；未知适配器拒绝', async () => {
  const registry = createModelAdapterRegistry();
  const port = registry.create('openai', { baseUrl: 'http://model.test', apiKey: 'k', model: 'deepseek-v4' }, { provider: 'deepseek', capabilities: ['tools'] });
  assert.ok(port instanceof ModelCapabilityGate);
  assert.equal(port.name, 'deepseek-v4');
  assert.deepEqual(port.row.key, { adapter: 'openai', endpoint: 'chat/completions', provider: 'deepseek', model: 'deepseek-v4' });
  assert.equal(port.row.cells.tools.status, 'declared');
  assert.deepEqual(registry.capabilityRow('openai', 'deepseek-v4', { provider: 'deepseek', capabilities: ['tools'] }), port.row);
  assert.equal(registry.capabilityRow('openai', 'deepseek-v4').cells.tools.status, 'unknown', '不声明即 unknown');
  assert.throws(() => registry.create('nope', { baseUrl: '', model: 'm' }),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR);
  assert.equal(registry.capabilityRow('custom', 'x').cells.text.status, 'unknown', '扩展适配器没有基线');
  const responses = registry.create('responses', { baseUrl: 'http://model.test', apiKey: 'k', model: 'gpt-x' });
  assert.ok(responses instanceof ModelCapabilityGate, '返回的是门禁而不是裸适配器');
  await assert.rejects(responses.generate(request({ messages: [{ role: 'user', content: 'x', files: [{ name: 'a.pdf', mediaType: 'application/pdf', data: 'AAA' }] }] })), /缺少必需能力：files/u);
});

test('路由候选说明：点名模型与修复方式；全部候选被跳过时 NOT_SUPPORTED 文案可读', async () => {
  const entries: RouterEntry[] = [
    { model: 'a', adapter: { name: 'a', generate: async () => ({}) }, capabilities: ['tools'] },
    { model: 'b', adapter: { name: 'b', generate: async () => ({}) } },
  ];
  const eligible = new ModelRouteCandidates(entries, withImage, { tokens: 1, streaming: false });
  assert.deepEqual(eligible.indices, []);
  const described = eligible.describe(entries);
  assert.match(described, /0:unsupported-images（模型 "a"） → 去掉图像附件/u);
  assert.match(described, /1:unknown-images（模型 "b"）/u);
  const router = new ModelRouter({ strategy: 'round-robin', entries });
  await assert.rejects(router.generate(withImage), (error: unknown) => {
    assert.ok(error instanceof AttestError);
    assert.equal(error.code, ErrorCode.NOT_SUPPORTED);
    assert.match(error.message, /无可用模型候选：0:unsupported-images,1:unknown-images。0:unsupported-images（模型 "a"）/u);
    return true;
  });
  assert.match(ModelCapabilityExplainer.describe(openAi('m'), ['images']), /模型 "m"（openai \/ chat\/completions） 缺少必需能力：images（去掉图像附件/u);
  assert.deepEqual(ModelCapabilityExplainer.missing(new ModelCapabilityMatrix().row(openAi('m')), ['images']), []);
});

test('改路由须满足同一能力要求：首模型中断后，缺能力的备选不派发，原费用记录保留', async () => {
  const seen: string[] = [];
  const spent: string[] = [];
  const failing: ModelPort = { name: 'primary', generate: async () => {
    seen.push('primary');
    throw new ModelCallError('stream cut', { retryable: true, usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 } });
  } };
  const alternate: ModelPort = { name: 'alternate', generate: async () => { seen.push('alternate'); spent.push('billed'); return { text: 'alt' }; } };
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'primary', adapter: failing, capabilities: ['tools', 'images'] },
    { model: 'alternate', adapter: alternate },
  ] });
  const usage: unknown[] = [];
  await assert.rejects(router.generate(withImage), (error: unknown) => {
    assert.ok(error instanceof ModelCallError);
    usage.push(error.usage);
    return true;
  });
  assert.deepEqual(seen, ['primary'], '未声明能力的备选不得改路由');
  assert.deepEqual(spent, []);
  assert.deepEqual(usage, [{ promptTokens: 3, completionTokens: 2, totalTokens: 5 }], '首模型已发生的用量随错误保留');
  // 声明了能力的备选才可接替。
  const capable = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'primary', adapter: failing, capabilities: ['tools', 'images'] },
    { model: 'alternate', adapter: alternate, capabilities: ['images'] },
  ] });
  assert.equal((await capable.generate(withImage)).text, 'alt');
});

test('ConfigBuilder.modelCapabilities：路由条目逐条一行（按预设解析适配器），快捷串一行，都没有则为空', () => {
  const builder = new ConfigBuilder();
  const presets: ProviderPresetConfig[] = [PRESET];
  const router = {
    strategy: 'round-robin' as const,
    entries: [
      { model: 'a', adapter: 'openai' as const, capabilities: ['tools' as const], maxContextTokens: 8_000 },
      { model: 'probe-v1', provider: 'probe' },
    ],
  };
  const rows = builder.modelCapabilities(router, undefined, presets);
  assert.deepEqual(rows.map((row) => [row.key.provider, row.key.model, row.key.adapter, row.key.endpoint]), [
    [undefined, 'a', 'openai', 'chat/completions'],
    ['probe', 'probe-v1', 'openai', 'chat/completions'],
  ]);
  assert.equal(rows[0]?.cells.tools.status, 'declared', '路由条目声明记为 declared');
  assert.equal(rows[0]?.cells.tools.evidence, undefined);
  assert.equal(rows[0]?.cells.maxContext.status, 'declared');
  assert.equal(rows[0]?.cells.images.status, 'unknown');
  assert.equal(rows[1]?.cells.tools.status, 'unknown');
  const shortcut = builder.modelCapabilities(undefined, { adapter: 'openai', provider: 'probe', model: 'probe-v1' }, presets);
  assert.deepEqual(shortcut.map((row) => row.key), [{ adapter: 'openai', endpoint: 'chat/completions', provider: 'probe', model: 'probe-v1' }]);
  assert.deepEqual(builder.modelCapabilities(undefined, undefined, presets), []);
  assert.throws(() => builder.modelCapabilities({ strategy: 'round-robin', entries: [{ model: 'x', provider: 'missing' }] }, undefined, presets),
    /未在厂商预设目录中登记/u, '拼错提供商与装配时同样拒绝');
});

test('预算层包在门禁外：缺能力的请求在预占前拒绝，账本不记未派发的尝试', async () => {
  const { inner, calls } = counting();
  const budget = new CostBudget(1, RoutePricing.mergeRoutePricing());
  const metered = new BudgetedModel(new ModelCapabilityGate(inner, { adapter: 'responses', endpoint: 'responses', model: 'gpt-x' },
    new ModelCapabilityMatrix()), budget);
  await assert.rejects(metered.generate(withImage), (error: unknown) => error instanceof AttestError && !(error instanceof BudgetExceededError));
  assert.equal(calls.length, 0);
  assert.equal(budget.snapshot().spentUsd, 0);
  assert.equal(budget.snapshot().pendingUsage?.length ?? 0, 0);
});
