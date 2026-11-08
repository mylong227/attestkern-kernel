/** 目标达成判定的严格首词解析（2026-11-07 审计 P1-56 回归）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GoalChecker } from '../../src/kernel/autonomy/goalChecker.ts';
import type { ModelOutput } from '../../src/contracts/ports/model/modelOutput.ts';
import type { ModelPort } from '../../src/contracts/ports/model/modelPort.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';
import { HarnessTexts } from '../../src/kernel/util/harnessTexts.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

test('parseAchieved：只认以 YES 开头的回答（理由里出现 YES 不算）', () => {
  assert.equal(GoalChecker.parseAchieved('YES，测试全绿'), true);
  assert.equal(GoalChecker.parseAchieved('YES'), true);
  assert.equal(GoalChecker.parseAchieved('NO，还差一步'), false);
  // 旧实现的子串匹配会把下面这些误判为达成。
  assert.equal(GoalChecker.parseAchieved('前序产出提到 "YES" 但任务未完成：NO'), false);
  assert.equal(GoalChecker.parseAchieved('理由：文档里写了 YES 字样'), false);
  assert.equal(GoalChecker.parseAchieved(''), false);
});

test('parseAchieved：首行否定修饰仍判未达成（保守）', () => {
  assert.equal(GoalChecker.parseAchieved('YES, not fully done'), false);
  assert.equal(GoalChecker.parseAchieved('YES但尚未完成'), false);
});

/** 记录最后一次请求的判定模型桩。 */
class CapturingModel implements ModelPort {
  public readonly name = 'capturing';
  public calls = 0;
  public last: ModelRequest | undefined;

  /**
   * @param request 模型请求。
   * @returns 恒「未达成」的判定文本。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.calls += 1;
    this.last = request;
    return { text: 'NO 未达成' };
  }
}

test('GoalChecker：提示词来自 defaults/harness-texts.json#goal（模板逐字）', async () => {
  const model = new CapturingModel();
  await new GoalChecker(model).check('完成任务', '进展一', { evidence: '- shell ok' });
  const messages = model.last?.messages ?? [];
  assert.equal(messages[0]?.content, HarnessTexts.goal('checkerSystem'));
  assert.equal(
    messages[1]?.content,
    '目标：\n完成任务\n\n最近的进展：\n进展一\n\n可复核的成功工具：\n- shell ok\n\n' +
      '目标是否已完全达成？只回答 YES 或 NO，并附一句理由。',
  );
  assert.equal(/\{[a-z]+\}/u.test(String(messages[1]?.content)), false, '不得残留模板占位符');
});

test('GoalChecker：空进展回落数据文案，机械证据未通过不调用模型', async () => {
  const model = new CapturingModel();
  const checker = new GoalChecker(model);
  await checker.check('G', '');
  assert.ok(String(model.last?.messages[1]?.content).includes('（无产出）'));
  const skipped = await checker.check('G', 'P', { mechanicallyVerified: false });
  assert.equal(skipped.achieved, false);
  assert.equal(skipped.raw, HarnessTexts.goal('mechanicalFailure'));
  assert.equal(model.calls, 1, '机械证据未通过时不得调用模型');
});

test('反硬编码：goalChecker 的文案只在 defaults/harness-texts.json#goal 里', async () => {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const source = readFileSync(`${repo}/src/kernel/autonomy/goalChecker.ts`, 'utf8');
  const gate = await GateScriptLoader.load<{ StyleCheck: { stripComments(text: string): string } }>(
    repo,
    'scripts/styleCheck.mjs',
  );
  const code = gate.StyleCheck.stripComments(source);
  for (const literal of [
    '你是目标达成度评审',
    '目标是否已完全达成',
    '可复核的成功工具',
    '机械证据未通过',
    '（无产出）',
  ]) {
    assert.equal(code.includes(literal), false, `goalChecker.ts 不得再硬编码文案：${literal}`);
  }
});
