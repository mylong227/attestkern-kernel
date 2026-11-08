/**
 * 工具暴露词表（`defaults/tool-exposure.json`）的配置化判据（2026-11-08 文案外置）。
 *
 * 覆盖：9 个类别的 id / 关键词 / 工具名 + 判定理由文案。两类断言：
 *  1. 词表加载后工具名全部落在 `TOOL_NAMES`（写错名字会因「未登记 ⇒ 恒可见」让类别表失真）；
 *  2. 规划器源码剥注释后不再出现词表与理由字面量（反硬编码）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { ToolExposureLexicon } from '../../src/kernel/core/toolExposureLexicon.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

test('tool-exposure：类别 id 稳定且每个类别有提示语与关键词', () => {
  const data = ToolExposureLexicon.load();
  assert.deepEqual(
    data.categories.map((category) => category.id),
    ['files', 'search', 'exec', 'web', 'visual', 'delegate', 'planning', 'memory', 'meta'],
  );
  for (const category of data.categories) {
    assert.ok(category.hint.length > 0, `类别 ${category.id} 缺提示语`);
    assert.ok(category.keywords.length > 0, `类别 ${category.id} 缺关键词`);
  }
});

test('tool-exposure：词表引用的工具名全部已登记', () => {
  const registered = new Set<string>(Object.values(TOOL_NAMES));
  for (const category of ToolExposureLexicon.categories()) {
    for (const tool of category.tools) {
      assert.equal(registered.has(tool), true, `类别 ${category.id} 引用了未登记工具 ${tool}`);
    }
  }
});

test('tool-exposure：判定理由模板逐字渲染', () => {
  assert.equal(
    ToolExposureLexicon.reason('noCategoryHit', { count: '33' }),
    '无类别命中 ⇒ 全部 33 个工具可见（fail-safe，不少给）',
  );
  assert.equal(
    ToolExposureLexicon.reason('matched', {
      categories: 'files,exec',
      kept: '13',
      total: '33',
      supplement: '2',
      deferred: '20',
    }),
    '命中类别 [files,exec] ⇒ 保留 13/33 个工具（其中 BM25 检索补入 2 个；延迟 20 个，可经 tool_search 找回）',
  );
});

test('反硬编码：词表与理由只在 defaults/tool-exposure.json 里', async () => {
  const source = readFileSync(`${REPO}/src/kernel/core/toolExposurePlanner.ts`, 'utf8');
  const gate = await GateScriptLoader.load<{ StyleCheck: { stripComments(text: string): string } }>(
    REPO,
    'scripts/styleCheck.mjs',
  );
  const code = gate.StyleCheck.stripComments(source);
  for (const literal of ['工作区文件读写', '无类别命中', '命中类别 [', '可经 tool_search 找回']) {
    assert.equal(code.includes(literal), false, `toolExposurePlanner.ts 不得再硬编码文案：${literal}`);
  }
});
