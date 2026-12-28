/**
 * 覆盖率补测（wave2 / protocols-derive）：`McpApprovalInputHandler` / `McpAskUserInputHandler` / `McpElicitation`。
 *
 * 纯内存替身：审批端口与上下文手写，不触网、不 spawn。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { McpInputRequiredContext } from '../../../../src/contracts/ports/mcp/mcpInputRequiredPort.ts';
import { McpApprovalInputHandler } from '../../../../src/protocols/mcp/mcpApprovalInputHandler.ts';
import { McpAskUserInputHandler } from '../../../../src/protocols/mcp/mcpAskUserInputHandler.ts';
import { McpElicitation } from '../../../../src/protocols/mcp/mcpElicitation.ts';
import { McpSkillService } from '../../../../src/protocols/mcp/mcpSkillService.ts';
import { McpToolIntegrity } from '../../../../src/protocols/mcp/mcpToolIntegrity.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import { testHost } from '../../../fixtures/testHost.ts';

const callOf = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: 'call-1',
  name,
  arguments: args,
});

/** 审批端口替身：记录请求并返回可控决策。 */
class ApprovalFake implements ApprovalPort {
  public readonly name = 'fake-approval';
  public readonly requests: { readonly toolName: string; readonly target: string }[] = [];
  public decision: 'allow' | 'deny' = 'allow';

  public async decide(request: { readonly toolName: string; readonly target: string }): Promise<'allow' | 'deny'> {
    this.requests.push({ toolName: request.toolName, target: request.target });
    return this.decision;
  }
}

const contextOf = (
  call: ToolCall,
  overrides: Partial<McpInputRequiredContext> = {},
): McpInputRequiredContext => ({
  call,
  sessionId: 'sess-1',
  attempt: 0,
  clientCapabilities: {},
  modern: false,
  ...overrides,
});

describe('McpApprovalInputHandler', () => {
  test('接管范围 / legacy / 缺 elicitation 能力', async () => {
    const approval = new ApprovalFake();
    const all = new McpApprovalInputHandler(approval);
    assert.equal(all.name, 'mcp-approval-input');
    assert.deepEqual(await all.evaluate(contextOf(callOf('write_file'))), { kind: 'allow' });
    assert.deepEqual(await all.evaluate(contextOf(callOf('write_file'), { modern: true })), {
      kind: 'deny',
      message:
        `客户端未声明 elicitation 能力，审批无法按 MRTR 完成（fail-closed）；` +
        `请在 clientCapabilities 中声明 elicitation`,
    });
    const scoped = new McpApprovalInputHandler(approval, { toolNames: ['shell'] });
    assert.deepEqual(await scoped.evaluate(contextOf(callOf('write_file'), { modern: true })), { kind: 'allow' });
    const scopedAsk = await scoped.evaluate(
      contextOf(callOf('shell'), { modern: true, clientCapabilities: { elicitation: {} } }),
    );
    assert.equal(scopedAsk.kind, 'input_required');
  });

  test('ask：生成 allow/deny elicitation 并透传自定义文案', async () => {
    const approval = new ApprovalFake();
    const handler = new McpApprovalInputHandler(approval, { messageOf: (call) => `确认 ${call.name}` });
    const decision = await handler.evaluate(
      contextOf(callOf('shell'), { modern: true, clientCapabilities: { elicitation: {} } }),
    );
    assert.equal(decision.kind, 'input_required');
    if (decision.kind !== 'input_required') return;
    const request = decision.inputRequests['approval'];
    assert.ok(request !== undefined);
    assert.equal(request.method, 'elicitation/create');
    assert.equal((request.params as { message: string }).message, '确认 shell');
    assert.deepEqual(decision.state, { tool: 'shell' });
    assert.equal(typeof decision.reason, 'string');
    const custom = new McpApprovalInputHandler(approval);
    const defaultMessage = await custom.evaluate(
      contextOf(callOf('write_file'), { modern: true, clientCapabilities: { elicitation: {} } }),
    );
  assert.equal(defaultMessage.kind, 'input_required');
  if (defaultMessage.kind !== 'input_required') return;
  assert.partialDeepStrictEqual(defaultMessage.inputRequests['approval'], { method: 'elicitation/create' });
  const params = defaultMessage.inputRequests['approval']?.params;
  assert.ok(params && typeof params === 'object' && 'message' in params);
  assert.match(String(params.message), /需要人工审批/u);
  });

  test('decide：未批准 / 策略拒绝 / 策略放行；审批目标提取', async () => {
    const approval = new ApprovalFake();
    const handler = new McpApprovalInputHandler(approval);
    const modern = { modern: true, clientCapabilities: { elicitation: {} } } as const;
    const declined = await handler.evaluate(
      contextOf(callOf('shell', { path: '/tmp/x' }), {
        ...modern,
        attempt: 1,
        inputResponses: { approval: { action: 'decline', content: {} } },
      }),
    );
    assert.deepEqual(declined, { kind: 'deny', message: `用户未批准工具 shell（fail-closed）` });
    const notAllow = await handler.evaluate(
      contextOf(callOf('shell'), {
        ...modern,
        attempt: 1,
        inputResponses: { approval: { action: 'accept', content: { decision: 'deny' } } },
      }),
    );
    assert.equal(notAllow.kind, 'deny');
    const unknownShape = await handler.evaluate(
      contextOf(callOf('shell'), { ...modern, attempt: 1, inputResponses: {} }),
    );
    assert.equal(unknownShape.kind, 'deny');

    approval.decision = 'allow';
    const accepted = await handler.evaluate(
      contextOf(callOf('shell', { path: '   /tmp/重要  ' }), {
        ...modern,
        attempt: 1,
        inputResponses: { approval: { action: 'accept', content: { decision: 'allow' } } },
      }),
    );
    assert.deepEqual(accepted, { kind: 'allow' });
    assert.deepEqual(approval.requests.at(-1), { toolName: 'shell', target: '   /tmp/重要  ' });
    approval.decision = 'deny';
    const policyDenied = await handler.evaluate(
      contextOf(callOf('shell'), {
        ...modern,
        attempt: 1,
        inputResponses: { approval: { action: 'accept', content: { decision: 'allow' } } },
      }),
    );
    assert.deepEqual(policyDenied, { kind: 'deny', message: `审批策略拒绝工具 shell（fail-closed）` });

    const targets: string[] = [];
    for (const argumentsOfCall of [
      { command: 'ls -la' },
      { url: 'http://localhost/x' },
      { target: 'x' },
      {},
      { path: 'x'.repeat(600) },
    ]) {
      const decision = await handler.evaluate(
        contextOf(callOf('write_file', argumentsOfCall), {
          ...modern,
          attempt: 1,
          inputResponses: { approval: { action: 'accept', content: { decision: 'allow' } } },
        }),
      );
      assert.equal(decision.kind, 'deny');
      targets.push(approval.requests.at(-1)?.target ?? '');
    }
    assert.equal(targets[0], 'ls -la');
    assert.equal(targets[1], 'http://localhost/x');
    assert.equal(targets[2], 'x');
    assert.equal(targets[3], 'write_file');
    assert.equal(targets[4]?.length, 500);
  });
});

describe('McpAskUserInputHandler', () => {
  test('非目标工具 / 无问题 / legacy / 缺能力', async () => {
    const handler = new McpAskUserInputHandler();
    assert.equal(handler.name, 'mcp-ask-user-input');
    assert.deepEqual(await handler.evaluate(contextOf(callOf('other'))), { kind: 'allow' });
    assert.deepEqual(await handler.evaluate(contextOf(callOf(TOOL_NAMES.askUser, { questions: [] }))), { kind: 'allow' });
    assert.deepEqual(await handler.evaluate(contextOf(callOf(TOOL_NAMES.askUser, { questions: 'x' }))), { kind: 'allow' });
    const questions = [{ id: 'q1', question: '继续？' }];
    assert.deepEqual(
      await handler.evaluate(contextOf(callOf(TOOL_NAMES.askUser, { questions }))),
      { kind: 'allow' },
    );
    const denied = await handler.evaluate(
      contextOf(callOf(TOOL_NAMES.askUser, { questions }), { modern: true }),
    );
    assert.equal(denied.kind, 'deny');
  });

  test('ask：问题 → elicitation 请求（header/选项/重复 id/缺 id/非法项）', async () => {
    const handler = new McpAskUserInputHandler({ toolName: 'ask' });
    const questions = [
      { id: 'a', question: 'Q1', header: '头', options: [{ label: 'x' }, { label: '' }, 5] },
      { id: 'a', question: 'Q2' },
      { question: 'Q3', options: [{ label: 'y' }] },
      'not-an-object',
    ];
    const decision = await handler.evaluate(
      contextOf(callOf('ask', { questions }), { modern: true, clientCapabilities: { elicitation: {} } }),
    );
    assert.equal(decision.kind, 'input_required');
    if (decision.kind !== 'input_required') return;
    const ids = Object.keys(decision.inputRequests);
    assert.deepEqual(ids, ['a', 'a#1', 'q2', 'q3']);
    const first = decision.inputRequests['a'];
    assert.ok(first !== undefined);
    assert.equal((first.params as { message: string }).message, '头：Q1');
    assert.deepEqual(
      (first.params as { requestedSchema: { properties: { answer: { enum: string[] } } } }).requestedSchema.properties.answer.enum,
      ['x'],
    );
    assert.deepEqual(decision.state, { tool: 'ask', ids: ['a', 'a#1', 'q2', 'q3'] });
  });

  test('answer：缺答重新请求；decline 记入 declined；accept 返回已答映射', async () => {
    const handler = new McpAskUserInputHandler();
    const questions = [
      { id: 'q1', question: '一' },
      { id: 'q2', question: '二', options: ['A', 'B'] },
    ];
    const modern = { modern: true, clientCapabilities: { elicitation: {} } } as const;
    const retry = await handler.evaluate(
      contextOf(callOf(TOOL_NAMES.askUser, { questions }), {
        ...modern,
        attempt: 1,
        inputResponses: { q1: { action: 'accept', content: { answer: '答案一' } } },
      }),
    );
    assert.equal(retry.kind, 'input_required');
    if (retry.kind !== 'input_required') return;
    assert.deepEqual(Object.keys(retry.inputRequests), ['q2']);
    assert.match(retry.reason ?? '', /缺少 1 个回答/u);
    const answered = await handler.evaluate(
      contextOf(callOf(TOOL_NAMES.askUser, { questions }), {
        ...modern,
        attempt: 1,
        inputResponses: {
          q1: { action: 'accept', content: { answer: '答案一' } },
          q2: { action: 'decline', content: {} },
        },
      }),
    );
    assert.equal(answered.kind, 'respond');
    if (answered.kind !== 'respond') return;
    assert.deepEqual(JSON.parse(answered.output), {
      answers: { q1: '答案一' },
      declined: ['q2'],
    });
  });
});

describe('McpSkillService', () => {
  test('未注入后端 -32601；完整 descriptor 字段与未知技能', () => {
    const bare = new McpSkillService(undefined);
    assert.throws(() => bare.list(), /未注入技能后端/u);
    assert.throws(() => bare.get({ name: 'x' }), /技能不存在/u);
    const registry = {
      list: () => [
        {
          name: 'skill-a',
          description: '说明',
          instructions: '步骤',
          tags: ['t'],
          license: 'MIT',
          compatibility: 'node>=22',
          metadata: { k: 'v' },
          allowedTools: ['read_file'],
        },
      ],
      get: (name: string) => (name === 'skill-a' ? { name: 'skill-a', description: '说明', instructions: '步骤' } : undefined),
    };
    const service = new McpSkillService(registry as unknown as ConstructorParameters<typeof McpSkillService>[0]);
    const listed = service.list() as { skills: Record<string, unknown>[] };
    assert.deepEqual(listed.skills[0], {
      name: 'skill-a',
      description: '说明',
      tags: ['t'],
      license: 'MIT',
      compatibility: 'node>=22',
      metadata: { k: 'v' },
      allowedTools: ['read_file'],
    });
    const got = service.get({ name: 'skill-a' }) as { instructions: string };
    assert.equal(got.instructions, '步骤');
    assert.throws(() => service.get({}), /非空 name/u);
    assert.throws(() => service.get({ name: 'missing' }), /技能不存在/u);
  });
});

describe('McpToolIntegrity', () => {
  test('首次基线 / 纯增删放行 / 同名改写拒绝 / 显式允许改写', () => {
    const integrity = new McpToolIntegrity(testHost);
    const first = integrity.check('srv', [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: {} } }]);
    assert.equal(first.ok, true);
    assert.equal(first.changed, false);
    const again = integrity.check('srv', [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: {} } }]);
    assert.equal(again.changed, false);
    const added = integrity.check('srv', [
      { name: 'a', description: 'd', inputSchema: { type: 'object', properties: {} } },
      { name: 'b', description: 'e', inputSchema: { type: 'object', properties: {} } },
    ]);
    assert.equal(added.ok, true);
    assert.equal(added.changed, true);
    assert.deepEqual(added.changedTools, ['b']);
    const modified = integrity.check('srv', [
      { name: 'a', description: '被篡改', inputSchema: { type: 'object', properties: {} } },
      { name: 'b', description: 'e', inputSchema: { type: 'object', properties: {} } },
    ]);
    assert.equal(modified.ok, false);
    assert.deepEqual(modified.changedTools, ['a']);
    const allowed = integrity.check(
      'srv',
      [
        { name: 'a', description: '再次改写', inputSchema: { type: 'object', properties: {} } },
        { name: 'b', description: 'e', inputSchema: { type: 'object', properties: {} } },
      ],
      true,
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.changed, true);
    const removed = integrity.check('srv', [{ name: 'b', description: 'e', inputSchema: { type: 'object', properties: {} } }], true);
    assert.equal(removed.ok, true);
    assert.equal(removed.changed, true);
    assert.equal(typeof McpToolIntegrity.fingerprintOf([]), 'string');
  });
});

describe('McpElicitation', () => {
  test('request / answerOf / stringOf 形状收敛', () => {
    const request = McpElicitation.request('说明', { a: { type: 'string' } }, ['a']);
    assert.deepEqual(request, {
      method: 'elicitation/create',
      params: {
        mode: 'form',
        message: '说明',
        requestedSchema: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
      },
    });
    assert.deepEqual(McpElicitation.answerOf(undefined), { action: 'unknown', content: {} });
    assert.deepEqual(McpElicitation.answerOf(null), { action: 'unknown', content: {} });
    assert.deepEqual(McpElicitation.answerOf('x'), { action: 'unknown', content: {} });
    assert.deepEqual(McpElicitation.answerOf({ action: 'weird' }), { action: 'unknown', content: {} });
    assert.deepEqual(McpElicitation.answerOf({ action: 'accept', content: 5 }), { action: 'accept', content: {} });
    assert.deepEqual(McpElicitation.answerOf({ action: 'decline', content: { a: 1 } }), {
      action: 'decline',
      content: { a: 1 },
    });
    assert.equal(McpElicitation.stringOf({ action: 'accept', content: { a: 'v' } }, 'a'), 'v');
    assert.equal(McpElicitation.stringOf({ action: 'accept', content: { a: '  ' } }, 'a'), undefined);
    assert.equal(McpElicitation.stringOf({ action: 'accept', content: { a: 1 } }, 'a'), undefined);
  });
});
