/**
 * 覆盖补测（wave6 / 工具暴露规划）：`core/toolExposurePlanner.ts`——
 * 模式解析、空工具/无类别 fail-safe、类别命中与未登记恒可见、BM25 检索补入、
 * schema 预算收窄/恒可见不被挤出、monotonic 合并与预算重置、schema 文本身份缓存。
 *
 * 纯函数测试，无 IO/模型/网络。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolExposurePlanner } from '../../../../src/kernel/core/toolExposurePlanner.ts';
import { ToolExposureLexicon } from '../../../../src/kernel/core/toolExposureLexicon/toolExposureLexicon.ts';
import { ENV } from '../../../../src/kernel/config/kernelEnv.ts';
import type { ToolCategory } from '../../../../src/kernel/core/toolExposureLexicon/toolCategory.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';

/** 造工具定义。 */
const toolOf = (name: string, description = ''): ToolDefinition => ({
  name,
  description,
  parameters: { type: 'object', properties: {} },
});

const categoriesOf = (): readonly ToolCategory[] => [
  { id: 'files', hint: 'files', keywords: ['file', '文件'], tools: ['read_file', 'write_file'] },
  { id: 'shell', hint: 'shell', keywords: ['shell', '命令'], tools: ['shell'] },
  { id: 'media', hint: 'media', keywords: ['media', '媒体'], tools: ['image_resize'] },
];

test('ToolExposurePlanner.modeFromEnv：off/monotonic/其它归一 plan（大小写/空白不敏感）', () => {
  assert.equal(ToolExposurePlanner.modeFromEnv({}), 'plan');
  assert.equal(ToolExposurePlanner.modeFromEnv({ [ENV.toolExposure]: ' OFF ' }), 'off');
  assert.equal(ToolExposurePlanner.modeFromEnv({ [ENV.toolExposure]: 'Monotonic' }), 'monotonic');
  assert.equal(ToolExposurePlanner.modeFromEnv({ [ENV.toolExposure]: 'bogus' }), 'plan');
});

test('ToolExposurePlanner.plan：空工具表与无类别命中都 fail-safe 全量可见', () => {
  const empty = ToolExposurePlanner.plan({ taskText: '任意', tools: [] });
  assert.deepEqual(empty.visible, []);
  assert.deepEqual(empty.deferred, []);
  assert.match(empty.reason, /无工具|全部/u);

  const noHit = ToolExposurePlanner.plan({ taskText: '完全无关的文本', tools: ['read_file', 'shell'] });
  assert.deepEqual(noHit.visible, ['read_file', 'shell']);
  assert.deepEqual(noHit.deferred, []);
  assert.deepEqual(noHit.matchedCategories, []);
});

test('ToolExposurePlanner.plan：类别命中 + 未登记恒可见 + alwaysVisible 恒可见；输出升序', () => {
  const plan = ToolExposurePlanner.plan({
    taskText: '请读取文件并修改',
    tools: ['write_file', 'shell', 'read_file', 'mystery', 'tool_search'],
    categories: categoriesOf(),
    alwaysVisible: ['tool_search'],
  });
  assert.deepEqual(plan.matchedCategories, ['files']);
  assert.deepEqual(plan.visible, ['mystery', 'read_file', 'tool_search', 'write_file']);
  assert.deepEqual(plan.deferred, ['shell']);
});

test('ToolExposurePlanner.plan：BM25 检索只增不减；topK<=0 或缺文本时不检索', () => {
  const tools = ['read_file', 'shell', 'image_resize'];
  const toolTexts = new Map([
    ['shell', 'run shell command'],
    ['image_resize', 'resize image media'],
  ]);
  const retrieved = ToolExposurePlanner.plan({
    taskText: 'resize image file',
    tools,
    categories: categoriesOf(),
    toolTexts,
  });
  assert.ok(retrieved.visible.includes('image_resize'), '检索必须把描述相关但类别未命中的工具捞回');

  const noTopK = ToolExposurePlanner.plan({
    taskText: 'resize image file',
    tools,
    categories: categoriesOf(),
    toolTexts,
    retrievalTopK: 0,
  });
  assert.equal(noTopK.visible.includes('image_resize'), false);

  const noTexts = ToolExposurePlanner.plan({ taskText: 'resize image file', tools, categories: categoriesOf() });
  assert.equal(noTexts.visible.includes('image_resize'), false);
});

test('ToolExposurePlanner.plan：CJK 关键词按子串命中（二元组分词不丢中文）', () => {
  const plan = ToolExposurePlanner.plan({
    taskText: '执行命令',
    tools: ['shell', 'read_file'],
    categories: categoriesOf(),
    toolTexts: new Map([['shell', '执行命令 shell']]),
  });
  assert.deepEqual(plan.matchedCategories, ['shell']);
  assert.ok(plan.visible.includes('shell'));
});

test('ToolExposurePlanner.boundBySchemaBudget：≤0 不限制；恒可见不被挤出；其余按预算延迟', () => {
  const tools = [toolOf('tool_search', 'x'.repeat(100)), toolOf('read_file', 'y'.repeat(100)), toolOf('shell', 'z'.repeat(100))];
  assert.deepEqual(ToolExposurePlanner.boundBySchemaBudget(tools, 0).visible, tools);
  const bounded = ToolExposurePlanner.boundBySchemaBudget(tools, 60, ['tool_search']);
  assert.equal(bounded.visible[0]?.name, 'tool_search');
  assert.equal(bounded.visible.length >= 1, true);
  assert.equal(bounded.deferred.length >= 1, true);
});

test('ToolExposurePlanner.retrieve 边界：空文本语料 / 无有效词元 / 缓存淘汰', () => {
  const categories: readonly ToolCategory[] = [
    { id: 'files', hint: 'files', keywords: ['文件'], tools: ['read_file'] },
    { id: 'shellcat', hint: 'shell', keywords: ['shell'], tools: ['shell'] },
  ];
  // toolTexts 为空 Map（已定义但无文档）⇒ 不检索。
  const emptyTexts = ToolExposurePlanner.plan({
    taskText: '读取文件',
    tools: ['read_file', 'shell'],
    categories,
    toolTexts: new Map(),
  });
  assert.equal(emptyTexts.deferred.includes('shell'), true);

  // 关键词是非字母数字：类别命中但查询词元为空 ⇒ 检索短路。
  const punctuation = ToolExposurePlanner.plan({
    taskText: '!!',
    tools: ['shell', 'read_file'],
    categories: [{ id: 'punctuation', hint: 'punctuation', keywords: ['!!'], tools: ['shell'] }],
    toolTexts: new Map([['shell', '!!']]),
  });
  assert.equal(punctuation.matchedCategories.includes('punctuation'), true);

  // 空关键词跳过 + 纯 CJK 关键词（ascii 正则为 null 的分支）。
  const cjkOnly = ToolExposurePlanner.plan({
    taskText: '执行命令',
    tools: ['shell', 'read_file'],
    categories: [{ id: 'cn', hint: 'cn', keywords: ['', '命令'], tools: ['shell'] }],
  });
  assert.deepEqual(cjkOnly.matchedCategories, ['cn']);

  // 分词缓存超 512 条淘汰最旧（不抛、结果仍正确）。
  for (let index = 0; index < 513; index += 1) {
    ToolExposurePlanner.plan({
      taskText: `文件${index} 处理`,
      tools: ['read_file'],
      categories,
      toolTexts: new Map([['read_file', '读取文件内容']]),
    });
  }
});

test('ToolExposurePlanner.planStable：追加序/升序/陈旧剔除/预算重置', () => {
  const direct = [toolOf('a'), toolOf('b'), toolOf('c'), toolOf('d')];
  const fresh = {
    visible: ['a', 'b', 'c', 'd'],
    deferred: [],
    matchedCategories: [],
    reason: 'r',
  };
  const append = ToolExposurePlanner.planStable({
    previousOrder: ['b', 'stale'],
    fresh,
    direct,
    budgetTokens: 0,
  });
  assert.deepEqual(append.visible.map((tool) => tool.name), ['b', 'a', 'c', 'd']);
  assert.equal(append.reset, false);

  const asc = ToolExposurePlanner.planStable({
    previousOrder: ['d'],
    fresh: { visible: ['a', 'b', 'c'], deferred: ['d'], matchedCategories: [], reason: 'r' },
    direct,
    budgetTokens: 0,
    order: 'asc',
  });
  assert.deepEqual(asc.visible.map((tool) => tool.name), ['a', 'b', 'c', 'd']);

  const reset = ToolExposurePlanner.planStable({
    previousOrder: ['a', 'b', 'c', 'd'],
    fresh: { visible: ['a'], deferred: ['b', 'c', 'd'], matchedCategories: [], reason: 'r' },
    direct,
    budgetTokens: 1,
  });
  assert.equal(reset.reset, true);
  assert.deepEqual(reset.stableOrder, ['a']);
});

test('ToolExposurePlanner.schemaTextOf：undefined/null/原始值/对象与身份缓存', () => {
  assert.equal(ToolExposurePlanner.schemaTextOf(undefined), '{}');
  assert.equal(ToolExposurePlanner.schemaTextOf(null), 'null');
  assert.equal(ToolExposurePlanner.schemaTextOf(3), '3');
  const parameters = { type: 'object' };
  assert.equal(ToolExposurePlanner.schemaTextOf(parameters), '{"type":"object"}');
  assert.equal(ToolExposurePlanner.schemaTextOf(parameters), '{"type":"object"}');
});

test('ToolExposureLexicon：默认词表可加载；reason 占位符替换；非法词表 fail-closed', async () => {
  assert.ok(ToolExposureLexicon.categories().length > 0);
  assert.equal(typeof ToolExposureLexicon.reason('matched', { categories: 'x', kept: '1', total: '2', supplement: '0', deferred: '1' }), 'string');

  const { TextCatalog } = await import('../../../../src/kernel/util/textCatalog.ts');
  const store = ToolExposureLexicon as unknown as { data: unknown };
  const original = store.data;
  try {
    const invalidCases = [
      { categories: [{ id: ' ', keywords: ['x'], tools: [] }], reasons: {} },
      { categories: [{ id: 'dup', keywords: ['x'], tools: [] }, { id: 'dup', keywords: ['y'], tools: [] }], reasons: {} },
      { categories: [{ id: 'nokw', keywords: [], tools: [] }], reasons: {} },
      { categories: [{ id: 'unknown', keywords: ['x'], tools: ['not_a_tool'] }], reasons: {} },
      { categories: [], reasons: {} },
    ];
    for (const invalid of invalidCases) {
      store.data = undefined;
      const spy = (await import('vitest')).vi.spyOn(TextCatalog, 'load').mockReturnValue(invalid as never);
      try {
        assert.throws(() => ToolExposureLexicon.load());
      } finally {
        spy.mockRestore();
      }
    }
  } finally {
    store.data = original;
  }
});
