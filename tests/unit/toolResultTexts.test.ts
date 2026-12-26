/**
 * 工具结果/交互文案目录（`defaults/tool-result-texts.json`）的配置化判据（2026-11-08 文案外置）。
 *
 * 首批覆盖 `plan_present`（计划审批交互与成功/失败回执）；断言：
 *  1. 扁平键可加载、可渲染；
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { toolResultTexts } from '../../src/kernel/adapters/tool/toolResultTexts.ts';

test('tool-result-texts：plan_present 文案逐字可取', () => {
  assert.equal(
    toolResultTexts.get(TOOL_NAMES.planPresent, 'header'),
    '计划审批',
  );
  assert.equal(
    toolResultTexts.get(TOOL_NAMES.planPresent, 'approved'),
    '计划已批准，开始执行。',
  );
  assert.throws(() => toolResultTexts.get(TOOL_NAMES.planPresent, 'not-a-real-key'));
});
