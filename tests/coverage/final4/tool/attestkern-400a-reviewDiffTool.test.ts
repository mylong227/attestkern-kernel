/**
 * 覆盖率收口（attestkern-400a / tool）：`ReviewDiffTool` 全分支。
 *
 * 模型端口用内存替身（不调用真实模型）：覆盖输入缺省、审查模型文本缺省、finding 字段
 * 缺省（line/evidence/suggestion/severity）与渲染排序。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { ModelOutput, ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { ReviewDiffTool } from '../../../../src/kernel/adapters/tool/verify/reviewDiffTool.ts';

const contextOf = (invokeModel?: ToolContext['invokeModel']): ToolContext =>
  ({ sessionId: 'attestkern-400a-review', workspaceRoot: '.', ...(invokeModel ? { invokeModel } : {}) }) as ToolContext;

const modelOf = (output: ModelOutput): ModelPort => ({
  name: 'attestkern-400a-reviewer',
  generate: async () => output,
});

const callOf = (args: Record<string, unknown>): ToolCall => ({
  id: 'attestkern-400a-review-call',
  name: 'review_diff',
  arguments: args,
});

const validDiff = '--- a/x.ts\n+++ b/x.ts\n+const a = 1;';

describe('ReviewDiffTool：输入与不可解析输出', () => {
  test('缺 diff 或 goal：回 emptyInput 失败结果', async () => {
    const tool = new ReviewDiffTool(modelOf({ text: '[]' }));
    const missingGoal = await tool.handle(callOf({ diff: validDiff }), contextOf());
    assert.equal(missingGoal.ok, false);
    const missingDiff = await tool.handle(callOf({ goal: '加一行' }), contextOf());
    assert.equal(missingDiff.ok, false);
  });

  test('模型无文本输出（undefined）：判为不可解析', async () => {
    const tool = new ReviewDiffTool(modelOf({}));
    const result = await tool.handle(callOf({ diff: validDiff, goal: '加一行' }), contextOf());
    assert.equal(result.ok, false);
  });
});

describe('ReviewDiffTool：解析与渲染', () => {
  test('缺省字段的 finding：severity→major、evidence 兜底、无 line/suggestion', async () => {
    const raw = JSON.stringify([
      { file: 'src/a.ts', issue: '命名不表意' },
      { file: '', issue: '缺文件名被丢弃' },
      { severity: 'nit' },
    ]);
    const tool = new ReviewDiffTool(modelOf({ text: raw }));
    const result = await tool.handle(callOf({ diff: validDiff, goal: '加一行' }), contextOf());
    assert.equal(result.ok, true);
    assert.match(String(result.output), /src\/a\.ts/u);
    assert.match(String(result.output), /major/u);
    assert.equal(String(result.output).includes('缺文件名被丢弃'), false);
  });

  test('完整 finding：按严重度排序（blocker 在前）+ line/suggestion 后缀', async () => {
    const raw = JSON.stringify({
      findings: [
        { severity: 'nit', file: 'src/z.ts', line: 9.7, issue: '小问题', evidence: 'e1', suggestion: '改成 x' },
        { severity: 'blocker', file: 'src/a.ts', line: 12, issue: '越界', evidence: 'e2' },
      ],
    });
    const tool = new ReviewDiffTool(modelOf({ text: raw }));
    const result = await tool.handle(
      callOf({ diff: validDiff, goal: '加一行', tests: '全部通过' }),
      contextOf(),
    );
    assert.equal(result.ok, true);
    const output = String(result.output);
    assert.ok(output.indexOf('src/a.ts') < output.indexOf('src/z.ts'), 'blocker 必须排在 nit 之前');
    assert.match(output, /:12/u);
    assert.match(output, /:9/u);
    assert.match(output, /改成 x/u);
  });

  test('markdown 围栏的空 findings 数组：明确 advisory（无发现）', async () => {
    const tool = new ReviewDiffTool(modelOf({ text: '```json\n[]\n```' }));
    const result = await tool.handle(callOf({ diff: validDiff, goal: '加一行' }), contextOf());
    assert.equal(result.ok, true);
    assert.match(String(result.output), /无|no findings|未发现/iu);
  });

  test('注入 invokeModel：review() 走宿主的模型调用缝', async () => {
    const tool = new ReviewDiffTool(modelOf({ text: '[]' }));
    const report = await tool.review({
      diff: validDiff,
      goal: '加一行',
      invokeModel: async (model, input) => {
        assert.equal(model.name, 'attestkern-400a-reviewer');
        assert.equal(input.role, 'reviewer');
        return { text: '[]' };
      },
    });
    assert.equal(report.ok, true);
    assert.deepEqual(report.findings, []);
  });

  test('非法 JSON：ok:false 且保留原文', async () => {
    const tool = new ReviewDiffTool(modelOf({ text: '{not-json' }));
    const report = await tool.review({ diff: validDiff, goal: '加一行' });
    assert.equal(report.ok, false);
    assert.equal(report.raw, '{not-json');
  });

  test('对象但无 findings 数组：不可解析', async () => {
    const tool = new ReviewDiffTool(modelOf({ text: '{"summary":"没有 findings 字段"}' }));
    const report = await tool.review({ diff: validDiff, goal: '加一行' });
    assert.equal(report.ok, false);
  });

  test('findings 数组含 null / 非对象项：逐项丢弃后仍可解析', async () => {
    const raw = JSON.stringify([null, 42, { file: 'src/ok.ts', issue: '可用项' }]);
    const tool = new ReviewDiffTool(modelOf({ text: raw }));
    const report = await tool.review({ diff: validDiff, goal: '加一行' });
    assert.equal(report.ok, true);
    assert.equal(report.findings.length, 1);
  });
});
