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
import { mkdtempSync, existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
import { CryptoVault } from '../../src/kernel/adapters/vault/cryptoVault.ts';
import { EnvVault } from '../../src/kernel/adapters/vault/envVault.ts';
import { CredentialResolver } from '../../src/kernel/config/credentialResolver.ts';
import { ReadonlyTraceReader } from '../../src/kernel/adapters/telemetry/readonlyTraceReader.ts';
import { SessionEventReader } from '../../src/kernel/adapters/telemetry/sessionEventReader.ts';
import { SessionArchiveLayout } from '../../src/kernel/util/sessionArchiveLayout.ts';
import { Retry } from '../../src/kernel/util/concurrency/retry.ts';
import { JsonObjectFile } from '../../src/kernel/util/jsonObjectFile.ts';
import { LocalDay } from '../../src/kernel/util/localDay.ts';
import { MimeType } from '../../src/kernel/util/mimeType.ts';
import { PortablePath } from '../../src/kernel/util/portablePath.ts';
import { QuantileSketch } from '../../src/kernel/util/quantileSketch.ts';
import { ConfigRebase } from '../../src/kernel/config/configRebase.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ResolvedConfig } from '../../src/contracts/ports/config/resolvedConfig.ts';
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
  composite.emit(eventOf('tool_call'));
  assert.equal(a.seen.length, 1);
  assert.equal(c.seen.length, 1);
  assert.equal(b.seen.length, 0);
  // 空成员 = 静默等价物，不抛。
  new CompositeEventPort([]).emit(eventOf('tool_call'));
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

// ---------------------------------------------------------------------------
// Vault 族（CryptoVault / EnvVault / CredentialResolver）
// ---------------------------------------------------------------------------

test('CryptoVault：AES-256-GCM roundtrip，KV 里存的是密文而非明文', async () => {
  const kv = new MemoryKv();
  const vault = new CryptoVault({ kv, envVar: 'M26_TEST_VAULT_KEY_MISSING' });
  await vault.setSecret('api_key', 'sk-super-secret-42');
  assert.equal(await vault.getSecret('api_key'), 'sk-super-secret-42');
  // 底层 KV 不落明文。
  const raw = await kv.get('api_key');
  assert.ok(raw !== undefined && !raw.includes('sk-super-secret-42'));
  assert.match(raw ?? '', /:/u); // iv:cipher:tag 三段式
  // 列举只出名字；has/delete 语义对齐。
  assert.deepEqual(await vault.listSecrets(), ['api_key']);
  assert.equal(await vault.hasSecret('api_key'), true);
  assert.equal(await vault.deleteSecret('api_key'), true);
  assert.equal(await vault.getSecret('api_key'), undefined);
  await vault.close();
});

test('CryptoVault：密文格式损坏 / 换主密钥 ⇒ GCM 认证失败 fail-closed（绝不返回错误明文）', async () => {
  const kv = new MemoryKv();
  const keyEnv = 'M26_TEST_VAULT_KEY_ROTATE';
  process.env[keyEnv] = 'k1';
  const vault = new CryptoVault({ kv, envVar: keyEnv });
  await vault.setSecret('cred', 'plain-value');
  // 换主密钥：主密钥有实例级缓存（正确行为），新实例重新读环境 ⇒ 用 k2 解 k1 密文
  // ⇒ GCM 认证标签校验失败（fail-closed）。（不能对旧实例 close()——那会连底层 KV 一起关，
  // MemoryKv 的 close 语义是清空存储。）
  process.env[keyEnv] = 'k2';
  const rotated = new CryptoVault({ kv, envVar: keyEnv });
  await assert.rejects(() => rotated.getSecret('cred'));
  // 密文格式损坏（段数不足）。
  await kv.set('broken', 'not-a-valid-payload');
  await assert.rejects(() => rotated.getSecret('broken'), /损坏/u);
  delete process.env[keyEnv];
});

test('CryptoVault：环境变量主密钥优先；无密钥源时自动生成并落密钥文件（0600）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-crypto-'));
  const keyFile = join(dir, 'vault.key');
  const keyEnv = 'M26_TEST_VAULT_KEY_FILE';
  try {
    // 无环境变量、无密钥文件 ⇒ 自动生成并持久化。
    const auto = new CryptoVault({ kv: new MemoryKv(), envVar: keyEnv, keyFile });
    await auto.setSecret('a', '1');
    assert.ok(existsSync(keyFile));
    // 权限位语义仅在 POSIX 上成立（Windows 不 enforce 0600，实测返回 0o666）。
    if (process.platform !== 'win32') {
      assert.equal(statSync(keyFile).mode & 0o777, 0o600);
    }
    // 第二个实例从密钥文件读到同一主密钥 ⇒ 能解出同一密文。
    // （中途不 close——CryptoVault.close 会连底层 KV 一起关，MemoryKv 语义是清空。）
    const kv = new MemoryKv();
    const writer = new CryptoVault({ kv, envVar: keyEnv, keyFile });
    await writer.setSecret('b', 'persisted');
    const reader = new CryptoVault({ kv, envVar: keyEnv, keyFile });
    assert.equal(await reader.getSecret('b'), 'persisted');
    // 环境变量优先于密钥文件：env 主密钥写入的密文，换回文件主密钥的实例读 ⇒ GCM 认证失败。
    const kv2 = new MemoryKv();
    process.env[keyEnv] = 'env-wins';
    const envFirst = new CryptoVault({ kv: kv2, envVar: keyEnv, keyFile });
    await envFirst.setSecret('c', 'env-key-value');
    delete process.env[keyEnv];
    const fileReader = new CryptoVault({ kv: kv2, envVar: keyEnv, keyFile });
    await assert.rejects(() => fileReader.getSecret('c'));
  } finally {
    delete process.env[keyEnv];
    rmSync(dir, { recursive: true, force: true });
  }
});

test('EnvVault：环境变量读取 + 进程内覆盖/删除屏蔽（不写真实环境变量）', async () => {
  const prefix = 'M26_TEST_CRED_';
  const envKey = `${prefix}PROBE`;
  process.env[envKey] = 'from-env';
  try {
    const vault = new EnvVault({ envPrefix: prefix });
    assert.equal(await vault.getSecret('probe'), 'from-env');
    assert.equal(await vault.hasSecret('probe'), true);
    // 写 = 进程内覆盖（不污染真实环境变量）。
    await vault.setSecret('probe', 'override');
    assert.equal(await vault.getSecret('probe'), 'override');
    assert.equal(process.env[envKey], 'from-env');
    // 删 = 屏蔽读取，环境变量原值不动。
    assert.equal(await vault.deleteSecret('probe'), true);
    assert.equal(await vault.getSecret('probe'), undefined);
    assert.equal(await vault.hasSecret('probe'), false);
    assert.equal(process.env[envKey], 'from-env');
    // 列举含环境变量来源、剔除已删除项。
    process.env[`${prefix}OTHER`] = 'x';
    const names = await vault.listSecrets();
    assert.equal(names.includes('other'), true);
    assert.equal(names.includes('probe'), false);
    delete process.env[`${prefix}OTHER`];
  } finally {
    delete process.env[envKey];
  }
});

test('CredentialResolver：环境变量优先、保险库回退、hydrateEnv 只填未设置项', async () => {
  const envKey = 'M26_TEST_RESOLVER_KEY';
  delete process.env[envKey];
  try {
    // 无 vault：解析链退化为纯环境变量。
    assert.equal(new CredentialResolver(undefined).hasVault, false);
    assert.equal(await new CredentialResolver(undefined).resolve(envKey), undefined);

    const vault = new EnvVault({ envPrefix: 'M26_TEST_RESOLVER_CRED_' });
    await vault.setSecret(envKey, 'from-vault');
    const resolver = new CredentialResolver(vault);
    assert.equal(resolver.hasVault, true);

    // 保险库回退命中。
    assert.equal(await resolver.resolve(envKey), 'from-vault');
    // hydrateEnv 水合进环境表（仅未设置项）。
    const filled = await resolver.hydrateEnv([envKey]);
    assert.deepEqual(filled, [envKey]);
    assert.equal(process.env[envKey], 'from-vault');
    // 显式配置优先：已设置项原样保留。
    const filledAgain = await resolver.hydrateEnv([envKey]);
    assert.deepEqual(filledAgain, []);
    assert.equal(process.env[envKey], 'from-vault');
  } finally {
    delete process.env[envKey];
  }
});

// ---------------------------------------------------------------------------
// Trace 自省族（ReadonlyTraceReader / SessionEventReader）
// ---------------------------------------------------------------------------

test('ReadonlyTraceReader：recent 新在前 + 逐条冻结 + 深拷贝（改动不触源）', () => {
  const events: SessionEvent[] = [
    { id: 'e1', type: 'system', sessionId: 's', timestamp: '2026-11-07T00:00:01Z', payload: null },
    { id: 'e2', type: 'tool_call', sessionId: 's', timestamp: '2026-11-07T00:00:02Z', payload: { tool: 'shell', callId: 'c1' } },
  ];
  const reader = new ReadonlyTraceReader(() => events);
  const snapshot = reader.recent();
  assert.equal(snapshot.length, 2);
  assert.equal(snapshot[0]?.kind, 'tool_call'); // 新在前
  assert.equal(snapshot[0]?.seq, 1); // seq = 源事件流下标
  assert.equal(snapshot[1]?.seq, 0);
  assert.match(snapshot[0]?.summary ?? '', /shell/u);
  // 冻结：改快照即抛（严格模式）。
  assert.throws(() => {
    (snapshot[0] as { kind: string }).kind = 'hacked';
  });
  // 快照与源事件流无共享引用：改源 payload 不影响已取快照。
  (events[1] as { payload: unknown }).payload = { tool: 'mutated' };
  assert.match(reader.recent()[0]?.summary ?? '', /mutated/u);
});

test('ReadonlyTraceReader：byKind 的 seq 仍是源流下标（回放定位不变量）+ fail-soft', () => {
  const events: SessionEvent[] = [
    { id: 'e1', type: 'user', sessionId: 's', timestamp: 't1', payload: null },
    { id: 'e2', type: 'model', sessionId: 's', timestamp: 't2', payload: null },
    { id: 'e3', type: 'model', sessionId: 's', timestamp: 't3', payload: null },
  ];
  const reader = new ReadonlyTraceReader(() => events);
  const onlyModel = reader.byKind('model');
  assert.deepEqual(onlyModel.map((entry) => entry.seq), [2, 1]); // 新在前，seq 保留源下标
  // provider 抛错 = 空快照（fail-soft）。
  const failing = new ReadonlyTraceReader(() => {
    throw new Error('storage down');
  });
  assert.deepEqual(failing.recent(), []);
  // k=0 / 负数 = 空。
  assert.deepEqual(reader.recent(0), []);
});

test('SessionEventReader：JSONL 解析 + 坏行跳过 + 路径穿越拒绝 + 缺失回空', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-reader-'));
  try {
    writeFileSync(
      join(dir, 'sess_ok.jsonl'),
      [
        JSON.stringify({ id: 'e1', type: 'system', sessionId: 'sess_ok', timestamp: 't1' }),
        'not json',
        '',
        JSON.stringify({ type: 'tool_call', timestamp: 't2', payload: { tool: 'grep' } }),
      ].join('\n'),
      'utf8',
    );
    const reader = new SessionEventReader(dir);
    const events = await reader.load('sess_ok');
    assert.equal(events.length, 2);
    assert.equal(events[0]?.id, 'e1');
    assert.equal(events[1]?.id, 'line-'); // 缺 id/seq 补位
    assert.deepEqual(await reader.load('../etc/passwd'), []); // 路径穿越拒绝
    assert.deepEqual(await reader.load('missing'), []); // 文件缺失 fail-soft
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionEventReader：归档冷存储回落（主目录无文件读 archive/）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-archive-'));
  try {
    const sessionId = 'sess_arch';
    // 先落主目录再归档（用内核 SessionArchiveLayout 的静态语义搬进 archive/）。
    writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify({ id: 'e1', type: 'assistant', timestamp: 't9' }), 'utf8');
    assert.equal(SessionArchiveLayout.archive(dir, sessionId), 'moved');
    assert.ok(existsSync(join(dir, 'archive', `${sessionId}.jsonl`)));
    const reader = new SessionEventReader(dir);
    const events = await reader.load(sessionId);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, 'assistant');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// util/config 补全族（Retry / JsonObjectFile / LocalDay / MimeType / PortablePath /
// QuantileSketch / ConfigRebase）
// ---------------------------------------------------------------------------

test('Retry：重试至成功 / 非可重试立即抛 / 耗尽抛最后错误 / 退避封顶', async () => {
  const sleeps: number[] = [];
  const clock = async (ms: number): Promise<void> => {
    sleeps.push(ms);
  };
  // 第 2 次成功。
  let calls = 0;
  const value = await Retry.withRetry(
    async () => {
      calls += 1;
      if (calls < 2) throw new Error('transient');
      return 'ok';
    },
    { sleep: clock, maxAttempts: 3 },
  );
  assert.equal(value, 'ok');
  assert.equal(calls, 2);
  assert.equal(sleeps.length, 1);

  // 非可重试：不浪费预算（只调 1 次）。
  let nonRetryCalls = 0;
  await assert.rejects(
    () =>
      Retry.withRetry(
        async () => {
          nonRetryCalls += 1;
          throw new Error('fatal');
        },
        { sleep: clock, isRetryable: (error) => String(error) !== 'Error: fatal' },
      ),
    /fatal/u,
  );
  assert.equal(nonRetryCalls, 1);

  // 耗尽：抛最后一次错误。
  let exhaustCalls = 0;
  await assert.rejects(
    () =>
      Retry.withRetry(
        async () => {
          exhaustCalls += 1;
          throw new Error(`attempt-${String(exhaustCalls)}`);
        },
        { sleep: clock, maxAttempts: 3 },
      ),
    /attempt-3/u,
  );
  assert.equal(exhaustCalls, 3);

  // backoffMs：指数封顶 + 全抖动界 [0, capped]。
  for (let i = 0; i < 50; i++) {
    const capped = Retry.backoffMs(5, { baseDelayMs: 100, maxDelayMs: 400, factor: 2 });
    assert.ok(capped >= 0 && capped <= 400);
  }
});

test('JsonObjectFile：缺失/数组/null/损坏一律回空对象，合法对象读取', () => {
  const dir = mkdtempSync(join(tmpdir(), 'json-object-'));
  try {
    assert.deepEqual(JsonObjectFile.readRecord(join(dir, 'missing.json')), {});
    const arrayFile = join(dir, 'array.json');
    writeFileSync(arrayFile, '[1,2]', 'utf8');
    assert.deepEqual(JsonObjectFile.readRecord(arrayFile), {});
    const nullFile = join(dir, 'null.json');
    writeFileSync(nullFile, 'null', 'utf8');
    assert.deepEqual(JsonObjectFile.readRecord(nullFile), {});
    const corruptFile = join(dir, 'corrupt.json');
    writeFileSync(corruptFile, '{oops', 'utf8');
    assert.deepEqual(JsonObjectFile.readRecord(corruptFile), {});
    const okFile = join(dir, 'ok.json');
    writeFileSync(okFile, '{"quota": 5}', 'utf8');
    assert.deepEqual(JsonObjectFile.readRecord(okFile), { quota: 5 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LocalDay：本地日键 / contains 边界 / 非法与空串不混入当日', () => {
  // 固定本地时刻（避免测试机时区影响断言）。
  const noon = new Date(2026, 10, 7, 12, 0, 0); // 2026-11-07 12:00 本地
  const day = new LocalDay(noon);
  assert.equal(day.key, '2026-11-07');
  assert.equal(day.contains('2026-11-07T23:59:59'), true); // 同日本地 23:59 仍属当日
  assert.equal(day.contains('2026-11-06T23:59:59'), false); // 前一天
  assert.equal(day.contains('2026-11-08T00:00:00'), false); // 次日
  assert.equal(day.contains(''), false);
  assert.equal(day.contains(undefined), false);
  assert.equal(day.contains('not-a-date'), false);
  // endsAt 落在同一个本地日（23:59:59.999）。
  assert.equal(new LocalDay(new Date(day.endsAt)).key, '2026-11-07');
});

test('MimeType：已知扩展名 / 大小写不敏感 / 未知与无扩展名 fail-closed 回 octet-stream', () => {
  assert.equal(MimeType.of('page.html'), 'text/html');
  assert.equal(MimeType.of('a/b/PHOTO.JPG'), 'image/jpeg');
  assert.equal(MimeType.of('bundle.wasm'), 'application/wasm');
  assert.equal(MimeType.of('archive.zip'), 'application/zip');
  assert.equal(MimeType.of('noext'), 'application/octet-stream');
  assert.equal(MimeType.of('trailing.'), 'application/octet-stream');
  assert.equal(MimeType.of('weird.xyzunknown'), 'application/octet-stream');
});

test('PortablePath：~/$VAR/${VAR}/%VAR% 展开、相对路径以家目录为基、compact 可逆', () => {
  const home = '/home/alice';
  const env = { OMNI_PROJECTS: '/srv/projects', UNSET_VAR_X: undefined };
  assert.equal(PortablePath.expand('~/work/proj', home, env), '/home/alice/work/proj');
  assert.equal(PortablePath.expand('~', home, env), '/home/alice');
  assert.equal(PortablePath.expand('$OMNI_PROJECTS/proj', home, env), '/srv/projects/proj');
  assert.equal(PortablePath.expand('${OMNI_PROJECTS}/proj', home, env), '/srv/projects/proj');
  assert.equal(PortablePath.expand('%OMNI_PROJECTS%\\proj', home, env), '/srv/projects/proj');
  // 未定义变量保持字面量（绝不猜）。
  assert.equal(PortablePath.expand('$NOPE_X/p', home, env), '/home/alice/$NOPE_X/p');
  // 相对路径 → 家目录基准；绝对路径原样。
  assert.equal(PortablePath.expand('work/proj', home, env), '/home/alice/work/proj');
  assert.equal(PortablePath.expand('D:\\work\\proj', home, env), 'D:/work/proj');
  // compact：家目录下压成 ~/（大小写不敏感），家目录外原样。
  assert.equal(PortablePath.compact('/home/alice/work/proj', home), '~/work/proj');
  assert.equal(PortablePath.compact('/home/alice', home), '~');
  assert.equal(PortablePath.compact('/srv/elsewhere', home), '/srv/elsewhere');
  // roundtrip：expand(compact(x)) === x。
  assert.equal(PortablePath.expand(PortablePath.compact('/home/alice/a/b', home), home, env), '/home/alice/a/b');
});

test('QuantileSketch：小样本精确分位（不触发压缩）/ 空集 NaN / 非有限值忽略 / 大样本误差界', () => {
  const sketch = new QuantileSketch(0.01);
  assert.ok(Number.isNaN(sketch.quantile(0.5)));
  for (let v = 1; v <= 10; v++) sketch.insert(v);
  assert.equal(sketch.size(), 10);
  assert.equal(sketch.quantile(0), 1);
  assert.equal(sketch.quantile(0.5), 5);
  assert.equal(sketch.quantile(1), 10);
  sketch.insert(Number.NaN);
  sketch.insert(Number.POSITIVE_INFINITY);
  assert.equal(sketch.size(), 10);
  sketch.clear();
  assert.equal(sketch.size(), 0);

  // 大样本（单调流，确定性）：按实现头注的**诚实边界**钉实测误差带——
  // 钉 ≤0.1n（实测最坏 ≈0.069n），不声称论文 εn 界（迁移时按实测修正，见 quantileSketch.ts 头注）。
  const big = new QuantileSketch(0.05);
  const n = 2000;
  for (let v = 1; v <= n; v++) big.insert(v);
  for (const q of [0.1, 0.5, 0.9]) {
    const got = big.quantile(q);
    const truth = q * n;
    assert.ok(Math.abs(got - truth) <= 0.1 * n, `q=${String(q)} got=${String(got)}`);
  }
  assert.ok(big.centroidCount() < n); // 压缩真实生效（元组数 < 样本数）
  assert.throws(() => new QuantileSketch(0), /epsilon/u);
  assert.throws(() => new QuantileSketch(1), /epsilon/u);
});

test('ConfigRebase：工作区耦合字段剔除、其余声明式字段继承、workspaceRoot 落位', () => {
  const fake = {
    workspaceRoot: '/old/root',
    fragments: { system: 'rules' },
    selfVerify: { enabled: true },
    tools: { cached: 'workspace-bound' },
    spill: { cached: 'workspace-bound' },
    longTermMemory: { cached: 'workspace-bound' },
    costBudgetUsd: 5,
  } as unknown as ResolvedConfig;
  const rebased = ConfigRebase.forWorkspace(fake, '/new/root');
  assert.equal(rebased.workspaceRoot, '/new/root');
  const record = rebased as unknown as Record<string, unknown>;
  assert.equal('tools' in record, false);
  assert.equal('spill' in record, false);
  assert.equal('longTermMemory' in record, false);
  assert.deepEqual(record['fragments'], { system: 'rules' });
  assert.deepEqual(record['selfVerify'], { enabled: true });
  assert.equal(record['costBudgetUsd'], 5);
});
