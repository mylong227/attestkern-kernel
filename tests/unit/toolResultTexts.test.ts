/**
 * 工具结果/交互文案目录（`defaults/tool-result-texts.json`）的配置化判据（2026-11-08 文案外置）。
 *
 * 首批覆盖 `plan_present`（计划审批交互与成功/失败回执）；两类断言：
 *  1. 扁平键可加载、可渲染；
 *  2. 源码剥注释后不再出现文案字面量（反硬编码）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { ToolResultTexts } from '../../src/kernel/util/toolResultTexts.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

test('tool-result-texts：plan_present 文案逐字可取', () => {
  assert.equal(
    ToolResultTexts.get(TOOL_NAMES.planPresent, 'header'),
    '计划审批',
  );
  assert.equal(
    ToolResultTexts.get(TOOL_NAMES.planPresent, 'approved'),
    '计划已批准，开始执行。',
  );
  assert.throws(() => ToolResultTexts.get(TOOL_NAMES.planPresent, 'not-a-real-key'));
});

test('反硬编码：plan_present 的交互文案只在 defaults/tool-result-texts.json 里', async () => {
  const source = readFileSync(`${REPO}/src/kernel/adapters/tool/plan/planPresentTool.ts`, 'utf8');
  const gate = await GateScriptLoader.load<{ StyleCheck: { stripComments(text: string): string } }>(
    REPO,
    'scripts/styleCheck.mjs',
  );
  const code = gate.StyleCheck.stripComments(source);
  for (const literal of [
    '计划审批',
    '是否批准以上计划开始执行',
    '计划已批准，开始执行',
    '用户回答缺失',
  ]) {
    assert.equal(code.includes(literal), false, `planPresentTool.ts 不得再硬编码文案：${literal}`);
  }
});
