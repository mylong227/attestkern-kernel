// M26 应用侧终盘收编判据——适配器补全族 / vault 族 / trace 自省族 / util 补全族 / skill+asset。
//
// 覆盖（随批次扩展）：
// - 批次 B：AskApproval（白名单派生不变量 + fail-closed）/ PlanApproval（只读白名单 +
//   LSP 全族回归）/ BUILTIN_APPROVAL_RULES（rm/del 拦截单一真源）/ GuardianApproval
//   （预检直判 + LLM 审查 + 异常 deny）/ GuardianPrompt / AskEscalation / AutoEscalation /
//   CompositeEventPort（扇出 fail-soft + flush 聚合）/ KV 三件套（memory/json-file/sqlite
//   行为对齐 + 失败路径）。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AskApproval } from '../../src/kernel/adapters/approval/askApproval.ts';
import { PLAN_ALLOWED_TOOLS, PlanApproval } from '../../src/kernel/adapters/approval/planApproval.ts';
import { BUILTIN_APPROVAL_RULES } from '../../src/kernel/adapters/approval/builtinApprovalRules.ts';
import { GuardianApproval } from '../../src/kernel/adapters/approval/guardianApproval.ts';
import { guardianPrompt, GuardianPrompt } from '../../src/kernel/adapters/approval/guardianPrompt.ts';
import { AskEscalation } from '../../src/kernel/adapters/escalation/askEscalation.ts';
import { AutoEscalation } from '../../src/kernel/adapters/escalation/autoEscalation.ts';
import { CompositeEventPort } from '../../src/kernel/adapters/event/compositeEventPort.ts';
import { MemoryKv } from '../../src/kernel/adapters/kv/memoryKv.ts';
import { JsonFileKv } from '../../src/kernel/adapters/kv/jsonFileKv.ts';
import { SqliteKv } from '../../src/kernel/adapters/kv/sqliteKv.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event.ts';
import type { EventPort } from '../../src/contracts/ports/runtime/eventPort.ts';
import type { ModelPort } from '../../src/contracts/ports/model/model.ts';

/** 审批请求夹具（最小字段）。 */
const approvalRequestOf = (toolName: string, target = 'x'): ApprovalRequest => ({
  sessionId: 'sess_test',
  toolName,
  target,
});

/** 固定文本模型替身（guardian LLM 路径判据用）。 */
class TextModel implements ModelPort {
  public readonly name = 'text-stub';
  public calls = 0;
  public constructor(private readonly reply: string | Error) {}
  public async generate(): Promise<{ text?: string }> {
    this.calls += 1;
    if (this.reply instanceof Error) throw this.reply;
    return { text: this.reply };
  }
}

/** 记录型事件端口替身（扇出判据用）。 */
class RecordingEventPort implements EventPort {
  public readonly name: string;
  public readonly seen: SessionEvent[] = [];
  public flushed = 0;
  public constructor(
    name: string,
    private readonly failEmit = false,
  ) {
    this.name = name;
  }
  public emit(event: SessionEvent): void {
    if (this.failEmit) throw new Error('sink down');
    (this.seen as SessionEvent[]).push(event);
  }
  public async flush(): Promise<void> {
    this.flushed += 1;
  }
}

const eventOf = (type: string): SessionEvent =>
  ({ type, sessionId: 'sess_test', timestamp: 0 }) as unknown as SessionEvent;

// ---------------------------------------------------------------------------
// AskApproval / PlanApproval / 内置规则
// ---------------------------------------------------------------------------

test('AskApproval：本地只读放行、联网与写类交回调、缺回调 fail-closed', async () => {
  const answered: string[] = [];
  const ask = new AskApproval({
    askHandler: async (request) => {
      answered.push(request.toolName);
      return 'allow';
    },
  });
  assert.equal(await ask.decide(approvalRequestOf(TOOL_NAMES.readFile)), 'allow');
  assert.equal(await ask.decide(approvalRequestOf(TOOL_NAMES.grep)), 'allow');
  // 联网两项在请求批准档必须询问（与 plan 白名单的刻意差异）。
  assert.equal(await ask.decide(approvalRequestOf(TOOL_NAMES.webSearch)), 'allow');
  assert.equal(await ask.decide(approvalRequestOf(TOOL_NAMES.shell)), 'allow');
  assert.deepEqual(answered, [TOOL_NAMES.webSearch, TOOL_NAMES.shell]);

  // fail-closed：问不到人 ≠ 放行。
  const silent = new AskApproval();
  assert.equal(await silent.decide(approvalRequestOf(TOOL_NAMES.shell)), 'deny');
  assert.equal(await silent.decide(approvalRequestOf(TOOL_NAMES.webFetch)), 'deny');
});

test('AskApproval：只读集合 = plan 白名单 − 联网两项（派生不变量，防两表漂移）', async () => {
  // 探针回调：任何触达都算白名单外泄（白名单命中必须不经过回调）。
  const probe = new AskApproval({
    askHandler: async (request) => {
      throw new Error(`whitelisted tool must not reach handler: ${request.toolName}`);
    },
  });
  for (const tool of PLAN_ALLOWED_TOOLS) {
    if (tool === TOOL_NAMES.webSearch || tool === TOOL_NAMES.webFetch) continue;
    assert.equal(await probe.decide(approvalRequestOf(tool)), 'allow', tool);
  }
  // 联网两项必须触达回调（请求批准档的刻意差异）。
  const seen: string[] = [];
  const ask = new AskApproval({
    askHandler: async (request) => {
      seen.push(request.toolName);
      return 'deny';
    },
  });
  await ask.decide(approvalRequestOf(TOOL_NAMES.webSearch));
  await ask.decide(approvalRequestOf(TOOL_NAMES.webFetch));
  assert.deepEqual(seen, [TOOL_NAMES.webSearch, TOOL_NAMES.webFetch]);
  // shell 不在任何只读白名单内（写类永远要问）。
  assert.equal(PLAN_ALLOWED_TOOLS.has(TOOL_NAMES.shell), false);
});

test('PlanApproval：只读白名单放行、写类/派生拒绝、extraAllowedTools 可扩展', async () => {
  const plan = new PlanApproval();
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.readFile)), 'allow');
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.askUser)), 'allow');
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.lspWorkspaceSymbols)), 'allow');
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.shell)), 'deny');
  assert.equal(await plan.decide(approvalRequestOf('rollback')), 'deny');

  const extended = new PlanApproval({ extraAllowedTools: ['my_custom_readonly'] });
  assert.equal(await extended.decide(approvalRequestOf('my_custom_readonly')), 'allow');
  // 白名单实例间不共享（extraAllowedTools 不污染内置表）。
  assert.equal(PLAN_ALLOWED_TOOLS.has('my_custom_readonly'), false);
});

test('BUILTIN_APPROVAL_RULES：rm/del 前缀 deny + readFile allow（默认档单一真源）', () => {
  assert.equal(BUILTIN_APPROVAL_RULES.length, 3);
  const byTool = BUILTIN_APPROVAL_RULES.filter((rule) => rule.toolName === TOOL_NAMES.shell);
  assert.deepEqual(
    byTool.map((rule) => rule.commandPrefix),
    ['rm ', 'del '],
  );
  for (const rule of byTool) assert.equal(rule.decision, 'deny');
  const readRule = BUILTIN_APPROVAL_RULES.find((rule) => rule.toolName === TOOL_NAMES.readFile);
  assert.equal(readRule?.decision, 'allow');
});

// ---------------------------------------------------------------------------
// GuardianApproval / GuardianPrompt
// ---------------------------------------------------------------------------

test('GuardianApproval：预检 deny/allow 直判不送模型，未命中送 LLM 裁决', async () => {
  const model = new TextModel('allow');
  const guardian = new GuardianApproval({
    model,
    preDenyPatterns: ['sudo', /format c:/i],
    preAllowPatterns: [/^read /i],
  });
  assert.equal(await guardian.decide(approvalRequestOf('shell', 'sudo rm -rf /')), 'deny');
  assert.equal(await guardian.decide(approvalRequestOf('shell', 'Format C: now')), 'deny');
  assert.equal(await guardian.decide(approvalRequestOf('shell', 'read config')), 'allow');
  assert.equal(model.calls, 0);

  assert.equal(await guardian.decide(approvalRequestOf('shell', 'run tests')), 'allow');
  assert.equal(model.calls, 1);
});

test('GuardianApproval：LLM 异常/无法识别一律 deny（fail-closed），deny 词优先于 allow', async () => {
  const boom = new GuardianApproval({ model: new TextModel(new Error('down')) });
  assert.equal(await boom.decide(approvalRequestOf('shell', 'run tests')), 'deny');

  const ambiguous = new GuardianApproval({ model: new TextModel('也许可以吧') });
  assert.equal(await ambiguous.decide(approvalRequestOf('shell', 'run tests')), 'deny');

  const both = new GuardianApproval({ model: new TextModel('I would allow but policy says deny') });
  assert.equal(await both.decide(approvalRequestOf('shell', 'run tests')), 'deny');

  const noText = new GuardianApproval({ model: new TextModel('') });
  assert.equal(await noText.decide(approvalRequestOf('shell', 'run tests')), 'deny');
});

test('GuardianPrompt：system 规则 + user 请求描述两条消息', () => {
  const messages = guardianPrompt.build(approvalRequestOf(TOOL_NAMES.shell, 'rm -rf /tmp/x'));
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, 'system');
  assert.match(messages[0]?.content ?? '', /allow|deny/u);
  assert.equal(messages[1]?.role, 'user');
  assert.match(messages[1]?.content ?? '', /rm -rf \/tmp\/x/u);
  // 独立实例与默认实例行为一致。
  const fresh = new GuardianPrompt();
  assert.deepEqual(fresh.build(approvalRequestOf('t', 'g')), guardianPrompt.build(approvalRequestOf('t', 'g')));
});

// ---------------------------------------------------------------------------
// Escalation ask / auto
// ---------------------------------------------------------------------------

test('AskEscalation：完全委派 askHandler', async () => {
  const calls: string[] = [];
  const ask = new AskEscalation({
    askHandler: async (request) => {
      calls.push(request.target);
      return calls.length === 1 ? 'escalate' : 'abort';
    },
  });
  assert.equal(await ask.decide({ sessionId: 's', toolName: 'shell', target: 'a', reason: 'r', deniedBy: 'sandbox' }), 'escalate');
  assert.equal(await ask.decide({ sessionId: 's', toolName: 'shell', target: 'b', reason: 'r', deniedBy: 'sandbox' }), 'abort');
  assert.deepEqual(calls, ['a', 'b']);
});

test('AutoEscalation：危险前缀 abort，其余 escalate；前缀表可覆盖', async () => {
  const auto = new AutoEscalation();
  assert.equal(await auto.decide({ sessionId: 's', toolName: 'shell', target: 'rm -rf /', reason: 'r', deniedBy: 'sandbox' }), 'abort');
  assert.equal(await auto.decide({ sessionId: 's', toolName: 'shell', target: 'del file', reason: 'r', deniedBy: 'sandbox' }), 'abort');
  assert.equal(await auto.decide({ sessionId: 's', toolName: 'shell', target: 'npm test', reason: 'r', deniedBy: 'sandbox' }), 'escalate');

  const custom = new AutoEscalation({ blockPrefixes: ['git push --force'] });
  assert.equal(await custom.decide({ sessionId: 's', toolName: 'shell', target: 'git push --force origin', reason: 'r', deniedBy: 'sandbox' }), 'abort');
  assert.equal(await custom.decide({ sessionId: 's', toolName: 'shell', target: 'rm -rf /', reason: 'r', deniedBy: 'sandbox' }), 'escalate');
});

// ---------------------------------------------------------------------------
// CompositeEventPort
// ---------------------------------------------------------------------------

test('CompositeEventPort：按序扇出、单成员故障 fail-soft、名称含成员清单', () => {
  const a = new RecordingEventPort('a');
  const b = new RecordingEventPort('b', true);
  const c = new RecordingEventPort('c');
  const composite = new CompositeEventPort([a, b, c]);
  assert.equal(composite.name, 'composite:a+b+c');
  // b 抛错不打断 a/c。
  composite.emit(eventOf('tool.call'));
  assert.equal(a.seen.length, 1);
  assert.equal(c.seen.length, 1);
  assert.equal(b.seen.length, 0);
  // 空成员 = 静默等价物，不抛。
  new CompositeEventPort([]).emit(eventOf('tool.call'));
});

test('CompositeEventPort：flush 聚合有缓冲成员、无 flush 成员跳过、成员 flush 故障不外溢', async () => {
  const buffered = new RecordingEventPort('buffered');
  const unbuffered: EventPort = { name: 'unbuffered', emit: () => {} };
  const broken = new RecordingEventPort('broken');
  (broken as { flush?: () => Promise<void> }).flush = async () => {
    throw new Error('flush boom');
  };
  const composite = new CompositeEventPort([buffered, unbuffered, broken]);
  await composite.flush();
  assert.equal(buffered.flushed, 1);
});

// ---------------------------------------------------------------------------
// KV 三件套
// ---------------------------------------------------------------------------

/** 三后端行为对齐判据（同一脚本跑 memory/json-file/sqlite）。 */
async function kvContractSweep(kv: MemoryKv | JsonFileKv | SqliteKv): Promise<void> {
  assert.equal(await kv.get('missing'), undefined);
  await kv.set('a', '1');
  await kv.set('b', '2');
  assert.equal(await kv.get('a'), '1');
  assert.equal(await kv.has('a'), true);
  assert.equal(await kv.has('zz'), false);
  assert.deepEqual([...(await kv.keys())].sort(), ['a', 'b']);
  const listed = await kv.list();
  assert.equal(listed.length, 2);
  for (const entry of listed) {
    assert.equal(typeof (entry as { key: string }).key, 'string');
    assert.equal(typeof (entry as { value: string }).value, 'string');
  }
  assert.equal((await kv.list('a')).length, 1);
  assert.equal(await kv.delete('a'), true);
  assert.equal(await kv.delete('a'), false);
  assert.equal(await kv.get('a'), undefined);
  await kv.close();
}

test('MemoryKv：KvPort 契约全操作', async () => {
  await kvContractSweep(new MemoryKv());
});

test('JsonFileKv：KvPort 契约 + 原子落盘 + 跨实例持久化', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-json-'));
  const filePath = join(dir, 'state.json');
  try {
    await kvContractSweep(new JsonFileKv(filePath));
    // 跨实例：重新打开读回持久化数据（a 已删、b 尚存）。
    const reopened = new JsonFileKv(filePath);
    assert.equal(await reopened.get('b'), '2');
    assert.equal(await reopened.get('a'), undefined);
    await reopened.close();
    assert.ok(existsSync(filePath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('JsonFileKv：目录不存在自动创建；损坏 JSON fail-closed 上抛（非 ENOENT 不吞）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-json-bad-'));
  const filePath = join(dir, 'nested', 'state.json');
  const corrupt = join(dir, 'corrupt.json');
  writeFileSync(corrupt, '{not json', 'utf8');
  try {
    const kv = new JsonFileKv(filePath);
    await kv.set('k', 'v');
    assert.equal(await kv.get('k'), 'v');
    await kv.close();

    const bad = new JsonFileKv(corrupt);
    await assert.rejects(() => bad.get('k'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SqliteKv：KvPort 契约 + upsert + list 形状归一（null 原型不可外泄）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-sqlite-'));
  try {
    await kvContractSweep(new SqliteKv(join(dir, 'state.db')));
    const kv = new SqliteKv(join(dir, 'state.db'));
    await kv.set('dup', 'old');
    await kv.set('dup', 'new');
    assert.equal(await kv.get('dup'), 'new');
    await kv.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SqliteKv：node:sqlite 两条失败路径可真实触发且给出可行动建议', async () => {
  const original = SqliteKv.requireImpl;
  try {
    SqliteKv.requireImpl = () => {
      throw new Error('module not found');
    };
    assert.throws(() => new SqliteKv(':memory:'), /node:sqlite/u);
    SqliteKv.requireImpl = () => ({});
    assert.throws(() => new SqliteKv(':memory:'), /node:sqlite/u);
  } finally {
    SqliteKv.requireImpl = original;
  }
});
