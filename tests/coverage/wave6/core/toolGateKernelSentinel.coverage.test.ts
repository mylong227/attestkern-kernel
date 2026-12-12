/**
 * 覆盖补测（wave6 / core 门禁域）：
 *  - `core/toolGate.ts`：监督否决、意图策略 enforce、plan 端口缺失/未提交/未批准、
 *    升级审批（缺省 / abort / escalate）、web_fetch 读类归类、浏览器截图写类归类、
 *    多文件补丁逐目标过沙箱、内联解释器补救提示；
 *  - `bootstrap/kernelSentinel.ts`：遥测断链 degraded、预算超限 degraded、插件计数、
 *    子探测抛错的问题码与 context 分区三态。
 *
 * 全部依赖注入桩：不发网络、不起子进程、不写真实存储。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { KernelSentinel } from '../../../../src/kernel/bootstrap/kernelSentinel.ts';
import { ToolGate } from '../../../../src/kernel/core/toolGate.ts';
import type { ApprovalDecision } from '../../../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';

/** 造一条工具调用。 */
const callOf = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: `call-${name}`,
  name,
  arguments: args,
});

/** 放行审批端口（记录调用次数）。 */
const allowAll = (): { readonly name: string; calls: number; decide: () => Promise<ApprovalDecision> } => {
  const port = {
    name: 'auto',
    calls: 0,
    decide: async (): Promise<ApprovalDecision> => {
      port.calls += 1;
      return 'allow';
    },
  };
  return port;
};

/** 恒放行沙箱。 */
const allowSandbox = { name: 'allow-all', check: async (): Promise<{ readonly allowed: true }> => ({ allowed: true }) };

/** 恒拒绝沙箱（可指定原因）。 */
const denySandbox = (reason: string, category: 'path' | 'os' | 'command' = 'os'): {
  readonly name: string;
  check: () => Promise<{ readonly allowed: false; readonly reason: string; readonly category: 'path' | 'os' | 'command' }>;
} => ({
  name: 'deny-all',
  check: async () => ({ allowed: false, reason, category }),
});

test('ToolGate：监督内核确定性否决优先于审批/沙箱（审批零调用）', async () => {
  const approvals = allowAll();
  const gate = new ToolGate({
    approvals,
    sandbox: allowSandbox,
    supervisor: { intercept: () => 'supervisor: 危险动作' } as never,
  });
  const denial = await gate.gate(callOf(TOOL_NAMES.readFile, { path: 'a.ts' }), 's-1');
  assert.equal(denial?.ok, false);
  assert.match(String(denial?.error), /supervisor/u);
  assert.equal(approvals.calls, 0);
});

test('ToolGate：意图策略 enforce 时高风险动作直接拒绝（审批零调用）', async () => {
  const previous = process.env.ATTESTKERN_INTENT_POLICY;
  process.env.ATTESTKERN_INTENT_POLICY = 'enforce';
  try {
    const approvals = allowAll();
    const gate = new ToolGate({ approvals, sandbox: allowSandbox });
    const denial = await gate.gate(callOf(TOOL_NAMES.rollback, { checkpoint: 'c1' }), 's-2');
    assert.equal(denial?.ok, false);
    assert.match(String(denial?.error), /意图策略拒绝高风险动作/u);
    assert.equal(approvals.calls, 0);
  } finally {
    if (previous === undefined) delete process.env.ATTESTKERN_INTENT_POLICY;
    else process.env.ATTESTKERN_INTENT_POLICY = previous;
  }
});

test('ToolGate：plan mode 缺计划端口 ⇒ 写类工具 fail-closed（审批零调用）', async () => {
  const approvals = allowAll();
  const gate = new ToolGate({ approvals, sandbox: allowSandbox, planMode: true });
  const denial = await gate.gate(callOf(TOOL_NAMES.writeFile, { path: 'a.ts', content: 'x' }), 's-3');
  assert.equal(denial?.ok, false);
  assert.match(String(denial?.error), /计划端口未注入/u);
  assert.equal(approvals.calls, 0);
});

test('ToolGate：plan 已声明但未提交 / 未批准 ⇒ 分别给出可归因拒因', async () => {
  const planOf = (state: { readonly status: 'drafting' | 'presented' | 'approved'; readonly steps: readonly never[] } | null) => ({
    name: 'plan',
    write: () => undefined,
    present: () => undefined,
    decide: () => undefined,
    get: () => state,
  });
  const gate = new ToolGate({
    approvals: allowAll(),
    sandbox: allowSandbox,
    planMode: true,
    plan: planOf(null),
  });
  const missing = await gate.gate(callOf(TOOL_NAMES.edit, { path: 'a.ts' }), 's-4');
  assert.match(String(missing?.error), /未提交计划/u);

  const pending = new ToolGate({
    approvals: allowAll(),
    sandbox: allowSandbox,
    planMode: true,
    plan: planOf({ status: 'presented', steps: [] }),
  });
  const unapproved = await pending.gate(callOf(TOOL_NAMES.edit, { path: 'a.ts' }), 's-5');
  assert.match(String(unapproved?.error), /未批准/u);
});

test('ToolGate：沙箱拒绝且未注入升级端口 ⇒ 保持拒绝并带类别/原因', async () => {
  const gate = new ToolGate({ approvals: allowAll(), sandbox: denySandbox('path escapes workspace', 'path') });
  const denial = await gate.gate(callOf(TOOL_NAMES.readFile, { path: '../x' }), 's-6');
  assert.equal(denial?.ok, false);
  assert.match(String(denial?.error), /sandbox 拒绝/u);
  assert.match(String(denial?.error), /\[path\]/u);
});

test('ToolGate：升级审批 abort ⇒ 拒绝；escalate + 提权沙箱放行 ⇒ 放行', async () => {
  const aborting = new ToolGate({
    approvals: allowAll(),
    sandbox: denySandbox('denied'),
    escalation: { name: 'esc', decide: async () => 'abort' } as never,
  });
  const denied = await aborting.gate(callOf(TOOL_NAMES.shell, { command: 'npm test' }), 's-7');
  assert.equal(denied?.ok, false);

  const allowing = new ToolGate({
    approvals: allowAll(),
    sandbox: denySandbox('denied'),
    escalation: { name: 'esc', decide: async () => 'escalate' } as never,
    elevatedSandbox: allowSandbox,
  });
  assert.equal(await allowing.gate(callOf(TOOL_NAMES.shell, { command: 'npm test' }), 's-8'), undefined);
});

test('ToolGate：升级审批 escalate 但未注入提权沙箱 ⇒ FAIL_CLOSED 实现复核后拒绝', async () => {
  const gate = new ToolGate({
    approvals: allowAll(),
    sandbox: denySandbox('denied'),
    escalation: { name: 'esc', decide: async () => 'escalate' } as never,
  });
  const denial = await gate.gate(callOf(TOOL_NAMES.shell, { command: 'npm test' }), 's-8b');
  assert.equal(denial?.ok, false);
  assert.match(String(denial?.error), /sandbox 拒绝/u);
});

test('ToolGate：web_fetch/view_image 归读、浏览器截图归写、多文件补丁逐目标过沙箱', async () => {
  const seen: string[] = [];
  const spySandbox = {
    name: 'spy',
    check: async (action: { readonly kind: string; readonly target: string }): Promise<{ readonly allowed: true }> => {
      seen.push(`${action.kind}:${action.target}`);
      return { allowed: true };
    },
  };
  const gate = new ToolGate({ approvals: allowAll(), sandbox: spySandbox });
  assert.equal(await gate.gate(callOf(TOOL_NAMES.webFetch, { url: 'https://example.invalid/x' }), 's-9'), undefined);
  assert.equal(
    await gate.gate(callOf(TOOL_NAMES.browserScreenshot, { url: 'https://example.invalid/page', output_path: 'shot.png' }), 's-10'),
    undefined,
  );
  const patch = ['--- a/one.ts', '+++ b/one.ts', '--- a/two.ts', '+++ b/two.ts'].join('\n');
  assert.equal(await gate.gate(callOf(TOOL_NAMES.applyPatch, { patch }), 's-11'), undefined);
  assert.deepEqual(seen, [
    'file_read:https://example.invalid/x',
    'file_write:shot.png',
    'file_write:one.ts',
    'file_write:two.ts',
  ]);
});

test('ToolGate：写类工具映射 file_write（write_file/edit/apply_patch/workflow_memory）', async () => {
  const seen: string[] = [];
  const spySandbox = {
    name: 'spy',
    check: async (action: { readonly kind: string; readonly target: string }): Promise<{ readonly allowed: true }> => {
      seen.push(`${action.kind}:${action.target}`);
      return { allowed: true };
    },
  };
  const gate = new ToolGate({ approvals: allowAll(), sandbox: spySandbox });
  for (const name of [TOOL_NAMES.writeFile, TOOL_NAMES.edit, TOOL_NAMES.workflowMemory]) {
    assert.equal(await gate.gate(callOf(name, { path: `${name}.ts` }), 's-write'), undefined);
  }
  assert.deepEqual(seen, [
    'file_write:write_file.ts',
    'file_write:edit.ts',
    'file_write:.attestkern/workflows.jsonl',
  ]);
});

test('ToolGate.repairHint：仅内联解释器命中时补可执行替代动作', () => {
  assert.match(ToolGate.repairHint('命中危险命令规则: node -e "x"'), /补救/u);
  assert.match(ToolGate.repairHint('命中危险命令规则: pwsh -c x'), /补救/u);
  assert.equal(ToolGate.repairHint('路径越界：../etc/passwd'), '');
});

/** 造一个只读假内核（哨兵输入）。 */
const kernelStub = (overrides: Record<string, unknown>): never =>
  ({
    receipts: undefined,
    telemetry: undefined,
    agent: { runningSessionIds: () => ['s-1'] },
    config: { costBudgetUsd: undefined, pluginStack: undefined, semanticRecall: undefined },
    runtime: { sandbox: { name: 'stub-sandbox' }, embedding: undefined },
    ...overrides,
  }) as never;

test('KernelSentinel：遥测断链 ⇒ degraded + TELEMETRY_CHAIN_BROKEN（detail 带 brokenAt）', () => {
  const sentinel = new KernelSentinel({
    kernel: kernelStub({
      telemetry: {
        verify: () => ({ state: 'broken' as const, ok: false, legacy: false, chainFieldsMissing: true, count: 3, brokenAt: 2, reason: 'prev-mismatch' }),
      },
    }),
  });
  const section = sentinel.report().sections.find((entry) => entry.name === 'telemetry');
  assert.equal(section?.status, 'degraded');
  assert.equal(section?.problems[0]?.code, 'TELEMETRY_CHAIN_BROKEN');
  assert.match(sentinel.report().summary, /telemetry:TELEMETRY_CHAIN_BROKEN/u);
});

test('KernelSentinel：预算超限 ⇒ degraded + BUDGET_EXCEEDED；仅配置限额 ⇒ ok', () => {
  const exceeded = new KernelSentinel({
    kernel: kernelStub({ config: { costBudgetUsd: 10, semanticRecall: undefined } }),
    budgetSnapshot: { spentUsd: 12, remainingUsd: -2, exceeded: true },
  });
  const degraded = exceeded.report().sections.find((entry) => entry.name === 'budget');
  assert.equal(degraded?.status, 'degraded');
  assert.equal(degraded?.problems[0]?.code, 'BUDGET_EXCEEDED');

  const configured = new KernelSentinel({
    kernel: kernelStub({ config: { costBudgetUsd: 10, semanticRecall: undefined } }),
  });
  const ok = configured.report().sections.find((entry) => entry.name === 'budget');
  assert.equal(ok?.status, 'ok');
  assert.equal((ok?.detail as { limitUsd: number }).limitUsd, 10);
});

test('KernelSentinel：插件栈在位 ⇒ 计数;收据/上下文分区按在位性给出 absent/ok/degraded', () => {
  const sentinel = new KernelSentinel({
    kernel: kernelStub({
      receipts: {
        issuerId: 'issuer-1',
        chain: { length: () => 4 },
        signed: true,
        anchored: false,
        persisted: true,
      },
      config: {
        costBudgetUsd: undefined,
        pluginStack: { names: () => ['p1', 'p2'] },
        semanticRecall: { mode: 'on' },
      },
    }),
    cacheReadout: () => ({ promptTokens: 1, cachedPromptTokens: 1, prefixReuseRatio: 1 }) as never,
  });
  const byName = new Map(sentinel.report().sections.map((entry) => [entry.name, entry]));
  assert.equal(byName.get('plugins')?.status, 'ok');
  assert.deepEqual((byName.get('plugins')?.detail as { count: number }).count, 2);
  assert.equal(byName.get('receipts')?.status, 'ok');
  assert.equal((byName.get('receipts')?.detail as { count: number }).count, 4);
  // semanticRecall requested=on 但 embedding 缺失 ⇒ degraded（BM25-only 降档不静默）。
  assert.equal(byName.get('context')?.status, 'degraded');
  assert.equal(byName.get('context')?.problems[0]?.code, 'SEMANTIC_RECALL_DEGRADED');
});

test('KernelSentinel：context 三态——全关且无缓存 ⇒ absent；仅缓存读数 ⇒ ok', () => {
  const absent = new KernelSentinel({ kernel: kernelStub({}) }).report().sections.find(
    (entry) => entry.name === 'context',
  );
  assert.equal(absent?.status, 'absent');

  const cached = new KernelSentinel({
    kernel: kernelStub({}),
    cacheReadout: () => ({ promptTokens: 2, cachedPromptTokens: 1, prefixReuseRatio: 0.5 }) as never,
  });
  const ok = cached.report().sections.find((entry) => entry.name === 'context');
  assert.equal(ok?.status, 'ok');
});
