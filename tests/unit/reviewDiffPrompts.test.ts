/**
 * 独立 diff 审查提示的配置化判据（2026-11-08 文案外置）。
 *
 * 审查 system/user 提示、findings 渲染模板与工具错误文案此前写死在 `reviewDiffTool.ts`；
 * 现全部走 `defaults/harness-texts.json#review`。本文件钉住：
 *  1. 模型请求逐字来自数据文件（含 tests 缺省占位）；
 *  2. findings 渲染（header/item/证据缺省/建议后缀）逐字来自数据；
 *  3. 反硬编码：剥注释后源码不得再出现文案字面量。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { ReviewDiffTool } from '../../src/kernel/adapters/tool/verify/reviewDiffTool.ts';
import type { ModelOutput } from '../../src/contracts/ports/model/modelOutput.ts';
import type { ModelPort } from '../../src/contracts/ports/model/modelPort.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { HarnessTexts } from '../../src/kernel/util/harnessTexts.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

/** 按预设文本作答的审查模型桩。 */
class CapturingModel implements ModelPort {
  public readonly name = 'capturing';
  public last: ModelRequest | undefined;

  /**
   * @param text 模型输出文本。
   */
  public constructor(private readonly text: string) {}

  /**
   * @param request 模型请求。
   * @returns 预设文本。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.last = request;
    return { text: this.text };
  }
}

const CONTEXT: ToolContext = { sessionId: 's', workspaceRoot: '/tmp' };

test('ReviewDiffTool：审查提示来自 defaults/harness-texts.json#review（逐字）', async () => {
  const model = new CapturingModel('[]');
  await new ReviewDiffTool(model).review({ goal: '改端口', diff: 'DIFF-BODY' });
  assert.equal(model.last?.messages[0]?.content, HarnessTexts.review('systemPrompt'));
  assert.equal(
    model.last?.messages[1]?.content,
    HarnessTexts.review('userPrompt', { goal: '改端口', tests: '（未提供）', diff: 'DIFF-BODY' }),
  );
  assert.equal(/\{[a-z]+\}/u.test(String(model.last?.messages[1]?.content)), false);
});

test('ReviewDiffTool：findings 渲染模板来自数据文件（含证据缺省）', async () => {
  const model = new CapturingModel(
    '[{"severity":"major","file":"a.ts","issue":"越界写","evidence":"第 3 行"}]',
  );
  const result = await new ReviewDiffTool(model).handle(
    { id: 'c1', name: TOOL_NAMES.reviewDiff, arguments: { diff: 'D', goal: 'G' } } as ToolCall,
    CONTEXT,
  );
  assert.equal(result.ok, true);
  const expected = [
    HarnessTexts.review('findingsHeader', { count: '1' }),
    HarnessTexts.review('findingItem', {
      index: '1',
      severity: 'major',
      file: 'a.ts',
      line: '',
      issue: '越界写',
      evidence: '第 3 行',
      suggestion: '',
    }),
  ].join('\n');
  assert.equal(result.output, expected);
});

test('ReviewDiffTool：空 findings 与空入参的错误文案来自数据文件', async () => {
  const empty = await new ReviewDiffTool(new CapturingModel('[]')).handle(
    { id: 'c2', name: TOOL_NAMES.reviewDiff, arguments: { diff: 'D', goal: 'G' } } as ToolCall,
    CONTEXT,
  );
  assert.equal(empty.output, HarnessTexts.review('noFindings'));
  const invalid = await new ReviewDiffTool(new CapturingModel('[]')).handle(
    { id: 'c3', name: TOOL_NAMES.reviewDiff, arguments: { diff: '', goal: '' } } as ToolCall,
    CONTEXT,
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error, HarnessTexts.review('emptyInput'));
});

test('反硬编码：reviewDiffTool 的文案只在 defaults/harness-texts.json#review 里', async () => {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const source = readFileSync(`${repo}/src/kernel/adapters/tool/verify/reviewDiffTool.ts`, 'utf8');
  const gate = await GateScriptLoader.load<{ StyleCheck: { stripComments(text: string): string } }>(
    repo,
    'scripts/styleCheck.mjs',
  );
  const code = gate.StyleCheck.stripComments(source);
  for (const literal of [
    '你是独立代码审查者',
    '任务目标：',
    '审查未发现可报告的问题',
    '审查发现',
    '模型未给出证据',
    '需要非空 diff 与 goal',
  ]) {
    assert.equal(code.includes(literal), false, `reviewDiffTool.ts 不得再硬编码文案：${literal}`);
  }
});
