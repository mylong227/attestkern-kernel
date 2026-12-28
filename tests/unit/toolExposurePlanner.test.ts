/**
 * 工具暴露规划器的行为判据（补 2026-11-08 词表外置后的覆盖）。
 *
 * 三类断言：
 *  1. 三道护栏（无工具 / 无类别命中 / 未登记恒可见）逐条钉住；
 *  2. 类别命中后按「命中 ∪ 恒可见 ∪ 未登记」给可见集，其余进延迟集；
 *  3. schema 预算收窄时不挤掉恒可见通道。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { toolExposureLexicon } from '../../src/kernel/context/toolExposureLexicon/toolExposureLexicon.ts';
import { ToolExposurePlanner } from '../../src/kernel/core/toolExposurePlanner.ts';

const planner = new ToolExposurePlanner(toolExposureLexicon);

test('只有名称的工具也参与预算，重复检索不会因缓存淘汰而改变结果', () => {
  const names = [{ name: 'first' }, { name: 'second' }];
  assert.deepEqual(ToolExposurePlanner.boundBySchemaBudget(names, 1).deferred, [names[1]]);
  const tools = [TOOL_NAMES.shell, TOOL_NAMES.readFile, TOOL_NAMES.webFetch];
  const categories = [
    { id: 'read', hint: '读取', keywords: ['读取', ' ', '！'], tools: [TOOL_NAMES.readFile] },
    { id: 'other', hint: '其他', keywords: ['external'], tools: [TOOL_NAMES.shell, TOOL_NAMES.webFetch] },
  ];
  const toolTexts = new Map<string, string>([[TOOL_NAMES.shell, 'initial unique'], [TOOL_NAMES.webFetch, 'other']]);
  const plan = (query: string) => planner.plan({
    taskText: '读取 ' + query, tools, categories, alwaysVisible: [], toolTexts,
  });
  const first = plan('initial unique');
  assert.deepEqual(first.visible, [TOOL_NAMES.shell, TOOL_NAMES.readFile].sort());
  assert.deepEqual(first.deferred, [TOOL_NAMES.webFetch]);
  assert.deepEqual(plan('initial unique'), first);
  for (let i = 0; i < 513; i++) plan(`query ${i}`);
  assert.deepEqual(plan('initial unique'), first);
  const large = 'x'.repeat(16_385) + ' other';
  assert.deepEqual(plan(large).deferred, [TOOL_NAMES.shell]);
  assert.deepEqual(plan(large), plan(large));

  // 只有标点的查询和缺少描述的工具均不能获得额外匹配。
  const empty = { tools, categories, alwaysVisible: [] };
  assert.deepEqual(planner.plan({ ...empty, taskText: '！', toolTexts }).visible, [TOOL_NAMES.readFile]);
  assert.deepEqual(planner.plan({ ...empty, taskText: '读取', toolTexts: new Map() }).visible, [TOOL_NAMES.readFile]);
});

test('同分工具的补入顺序不受工具表注册顺序影响', () => {
  const tools = [TOOL_NAMES.readFile, TOOL_NAMES.shell, TOOL_NAMES.webFetch];
  const toolTexts = new Map<string, string>([
    [TOOL_NAMES.readFile, '读取文件'], [TOOL_NAMES.shell, 'zeta'], [TOOL_NAMES.webFetch, 'zeta'],
  ]);
  const input = { taskText: '读取文件 zeta', toolTexts };
  const plan = planner.plan({ ...input, tools });
  const reversed = planner.plan({ ...input, tools: [...tools].reverse() });
  assert.deepEqual([...plan.visible].sort(), [...reversed.visible].sort());
  assert.ok(plan.visible.includes(TOOL_NAMES.shell));
});

test('ToolExposurePlanner：无工具 ⇒ 全部可见（无可判定对象）', () => {
  const plan = planner.plan({ taskText: '读取文件', tools: [] });
  assert.deepEqual(plan.visible, []);
  assert.deepEqual(plan.deferred, []);
  assert.equal(plan.reason.includes('无已注册工具'), true);
});

test('ToolExposurePlanner：无类别命中 ⇒ fail-safe 全部可见', () => {
  const tools = [TOOL_NAMES.readFile, TOOL_NAMES.shell];
  const plan = planner.plan({ taskText: '今天天气怎么样', tools });
  assert.deepEqual(plan.visible, [...tools].sort());
  assert.deepEqual(plan.deferred, []);
  assert.equal(plan.reason.includes('无类别命中'), true);
});

test('ToolExposurePlanner：命中类别保留该类工具，未登记工具恒可见', () => {
  const tools = [TOOL_NAMES.readFile, TOOL_NAMES.shell, 'plugin_tool'];
  const plan = planner.plan({ taskText: '帮我读取文件', tools });
  assert.deepEqual(plan.matchedCategories, ['files']);
  assert.equal(plan.visible.includes(TOOL_NAMES.readFile), true);
  assert.equal(plan.visible.includes('plugin_tool'), true);
  assert.equal(plan.deferred.includes(TOOL_NAMES.shell), true);
});

test('ToolExposurePlanner：DEFAULT_CATEGORIES 来自词表且 id 稳定', () => {
  assert.deepEqual(
    planner.defaultCategories.map((category) => category.id),
    ['files', 'search', 'exec', 'web', 'visual', 'delegate', 'planning', 'memory', 'meta'],
  );
});

test('ToolExposurePlanner：schema 预算不挤掉恒可见通道', () => {
  const tools = [
    { name: TOOL_NAMES.toolSearch, description: 'x'.repeat(400), parameters: {} },
    { name: 'big_a', description: 'y'.repeat(400), parameters: {} },
    { name: 'big_b', description: 'z'.repeat(400), parameters: {} },
  ];
  const bounded = ToolExposurePlanner.boundBySchemaBudget(tools, 10);
  assert.deepEqual(
    bounded.visible.map((tool) => tool.name),
    [TOOL_NAMES.toolSearch],
  );
  assert.deepEqual(
    bounded.deferred.map((tool) => tool.name),
    ['big_a', 'big_b'],
  );
});

test('ToolExposurePlanner：BM25 检索把类别未覆盖的工具捞回可见集', () => {
  const tools = [TOOL_NAMES.readFile, TOOL_NAMES.shell, TOOL_NAMES.webFetch];
  const toolTexts = new Map<string, string>([
    [TOOL_NAMES.readFile, '读取文件'],
    [TOOL_NAMES.shell, '部署 服务器 上线'],
    [TOOL_NAMES.webFetch, '抓取网页'],
  ]);
  const plan = planner.plan({
    taskText: '读取文件并部署到服务器',
    tools,
    toolTexts,
  });
  assert.equal(plan.matchedCategories.includes('files'), true);
  assert.equal(plan.visible.includes(TOOL_NAMES.readFile), true);
  assert.equal(plan.visible.includes(TOOL_NAMES.shell), true);
  assert.equal(plan.deferred.includes(TOOL_NAMES.webFetch), true);
  assert.equal(plan.reason.includes('BM25 检索补入'), true);
  // 第二次同文本走 token 缓存（命中分支）。
  const again = planner.plan({
    taskText: '读取文件并部署到服务器',
    tools,
    toolTexts,
  });
  assert.deepEqual(again.visible, plan.visible);
});

test('ToolExposurePlanner：ATTESTKERN_TOOL_EXPOSURE 只认显式 off', () => {
  assert.equal(ToolExposurePlanner.modeFromEnv({}), 'plan');
  assert.equal(ToolExposurePlanner.modeFromEnv({ ATTESTKERN_TOOL_EXPOSURE: ' OFF ' }), 'off');
  assert.equal(ToolExposurePlanner.modeFromEnv({ ATTESTKERN_TOOL_EXPOSURE: 'plan' }), 'plan');
});
