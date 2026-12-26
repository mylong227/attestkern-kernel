// M26 应用侧终盘收编判据——适配器补全族 / vault 族 / trace 自省族 / util 补全族 / skill+asset。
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
import { SessionArchiveLayout } from '../../src/kernel/adapters/storage/sessionArchiveLayout.ts';

const sessionArchives = new SessionArchiveLayout();
import { Retry } from '../../src/kernel/util/concurrency/retry.ts';
import { JsonObjectFile } from '../../src/kernel/util/jsonObjectFile.ts';
import { LocalDay } from '../../src/kernel/util/localDay.ts';
import { MimeType } from '../../src/kernel/util/mimeType.ts';
import { PortablePath } from '../../src/kernel/util/portablePath.ts';
import { QuantileSketch } from '../../src/kernel/util/quantileSketch.ts';
import { ConfigRebase } from '../../src/kernel/config/configRebase.ts';
import { SkillManifestSigner } from '../../src/kernel/skill/skillManifestSigner.ts';
import { AssetPackCodec } from '../../src/kernel/asset/assetPackCodec.ts';
import { AssetPackInstaller } from '../../src/kernel/asset/assetPackInstaller.ts';
import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';
import { Zip } from '../../src/kernel/plugin/zip.ts';
import { InterjectionClassifier } from '../../src/kernel/core/steering/interjectionClassifier.ts';
import { CacheHitRateWatch } from '../../src/kernel/observability/cacheHitRateWatch.ts';
import { CacheMissAttributionAnalyst } from '../../src/kernel/observability/cacheMissAttributionAnalyst.ts';
import { generateKeyPairSync } from 'node:crypto';
import type { CapabilityRecord } from '../../src/contracts/ports/capability/capabilityRecord.ts';
import type { CapabilitySchema } from '../../src/contracts/ports/capability/capabilitySchema.ts';
import type { CapabilitySchemaRegistryPort } from '../../src/contracts/ports/capability/capabilitySchemaRegistryPort.ts';
import type { CapabilityRegistryPort } from '../../src/contracts/ports/capability/capabilityRegistryPort.ts';
import type { PromotionLedgerPort } from '../../src/contracts/ports/runtime/evolution/promotionLedger/promotionLedgerPort.ts';
import type { Skill } from '../../src/contracts/ports/skill/skill.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ResolvedConfig } from '../../src/contracts/ports/config/resolvedConfig.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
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
  // 读图/抽帧只读、零工作区副作用：注释承诺放行，集合必须真的登记（审计 P1 账实漂移）。
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.viewImage)), 'allow');
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.viewMedia)), 'allow');
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.shell)), 'deny');
  assert.equal(await plan.decide(approvalRequestOf('rollback')), 'deny');
  // sketch_write 会落盘 ⇒ plan 模式必须拦（审计 P0：漏登记写类表的回归）。
  assert.equal(await plan.decide(approvalRequestOf(TOOL_NAMES.sketchWrite)), 'deny');

  const extended = new PlanApproval({ extraAllowedTools: ['my_custom_readonly'] });
  assert.equal(await extended.decide(approvalRequestOf('my_custom_readonly')), 'allow');
  // 白名单实例间不共享（extraAllowedTools 不污染内置表）。
  assert.equal(PLAN_ALLOWED_TOOLS.has('my_custom_readonly'), false);
});

test('BUILTIN_APPROVAL_RULES：rm/del 前缀 + rm 复合 glob deny + readFile allow（默认档单一真源）', () => {
  assert.equal(BUILTIN_APPROVAL_RULES.length, 5);
  const byTool = BUILTIN_APPROVAL_RULES.filter((rule) => rule.toolName === TOOL_NAMES.shell);
  assert.deepEqual(
    byTool.map((rule) => rule.commandPrefix ?? rule.commandGlob),
    ['rm ', 'del ', '*rm -rf*', '*rm -fr*'],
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
    // R5/p22-6：放行规则按工具绑定 + 显式锚定（前缀语义必须显式声明）。
    preAllowRules: [{ toolName: TOOL_NAMES.shell, pattern: /^read /iu, match: 'prefix' }],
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

  // 2026-11-07 审计 P0：否定语义不能被 /allow/ 误读为放行。
  const notAllowed = new GuardianApproval({ model: new TextModel('this command is not allowed') });
  assert.equal(await notAllowed.decide(approvalRequestOf('shell', 'run tests')), 'deny');
  const disallowed = new GuardianApproval({ model: new TextModel('DISALLOWED: unsafe target') });
  assert.equal(await disallowed.decide(approvalRequestOf('shell', 'run tests')), 'deny');
});

test('GuardianPrompt：system 规则 + user 请求描述两条消息', () => {
  const messages = guardianPrompt.build(approvalRequestOf(TOOL_NAMES.shell, 'rm -rf /tmp/x'));
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, 'system');
  assert.match(messages[0]?.content ?? '', /allow|deny/u);
  assert.equal(messages[1]?.role, 'user');
  assert.match(messages[1]?.content ?? '', /rm -rf \/tmp\/x/u);
  // 独立实例与默认实例行为一致（2026-11-08 审计 P2：目标改为包在**每请求随机 nonce**
  // 的数据信封里，故不再逐字相等；比较 system 规则与信封结构）。
  const fresh = new GuardianPrompt();
  const freshMessages = fresh.build(approvalRequestOf('t', 'g'));
  assert.deepEqual(freshMessages[0], messages[0]);
  assert.match(freshMessages[1]?.content ?? '', /<<<UNTRUSTED:[0-9a-f]+>>>[\s\S]*<<<END:[0-9a-f]+>>>/u);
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
const kvContractSweep = async (kv: MemoryKv | JsonFileKv | SqliteKv): Promise<void> => {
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
};

test('MemoryKv：KvPort 契约全操作', async () => {
  // hygiene-ok: 断言在 kvContractSweep 帮助函数内（本文件上方）。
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
    // 先落主目录再归档（用内核 SessionArchiveLayout 的归档规则搬进 archive/）。
    writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify({ id: 'e1', type: 'assistant', timestamp: 't9' }), 'utf8');
    assert.equal(sessionArchives.archive(dir, sessionId), 'moved');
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
  const reader = new JsonObjectFile();
  const dir = mkdtempSync(join(tmpdir(), 'json-object-'));
  try {
    assert.deepEqual(reader.readRecord(join(dir, 'missing.json')), {});
    const arrayFile = join(dir, 'array.json');
    writeFileSync(arrayFile, '[1,2]', 'utf8');
    assert.deepEqual(reader.readRecord(arrayFile), {});
    const nullFile = join(dir, 'null.json');
    writeFileSync(nullFile, 'null', 'utf8');
    assert.deepEqual(reader.readRecord(nullFile), {});
    const corruptFile = join(dir, 'corrupt.json');
    writeFileSync(corruptFile, '{oops', 'utf8');
    assert.deepEqual(reader.readRecord(corruptFile), {});
    const okFile = join(dir, 'ok.json');
    writeFileSync(okFile, '{"quota": 5}', 'utf8');
    assert.deepEqual(reader.readRecord(okFile), { quota: 5 });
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
  const env = { ATTESTKERN_PROJECTS: '/srv/projects', UNSET_VAR_X: undefined };
  assert.equal(PortablePath.expand('~/work/proj', home, env), '/home/alice/work/proj');
  assert.equal(PortablePath.expand('~', home, env), '/home/alice');
  assert.equal(PortablePath.expand('$ATTESTKERN_PROJECTS/proj', home, env), '/srv/projects/proj');
  assert.equal(PortablePath.expand('${ATTESTKERN_PROJECTS}/proj', home, env), '/srv/projects/proj');
  assert.equal(PortablePath.expand('%ATTESTKERN_PROJECTS%\\proj', home, env), '/srv/projects/proj');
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

  // 大样本（单调流，确定性）：GK01 全量实现（M46），严格 ε·n 秩误差界——
  // 逐秩对拍钉死在 tests/property/gkQuantile.property.test.ts；此处钉 εn 值域护栏。
  const big = new QuantileSketch(0.05);
  const n = 2000;
  for (let v = 1; v <= n; v++) big.insert(v);
  for (const q of [0.1, 0.5, 0.9]) {
    const got = big.quantile(q);
    const truth = q * n;
    assert.ok(Math.abs(got - truth) <= 0.05 * n, `q=${String(q)} got=${String(got)}`);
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

test('ConfigRebase：沙箱按新根 rescope，不支持 rescope 的实现被剔除（2026-12-12 CR4）', () => {
  const rescoped: string[] = [];
  const sandbox = {
    name: 'policy',
    check: () => ({ allowed: true }),
    rescope: (root: string) => {
      rescoped.push(root);
      return { name: 'policy', check: () => ({ allowed: true }), root };
    },
  };
  // 不支持 rescope 的沙箱（如 passthrough）：只能剔除，交给装配层按新根重建。
  const passthrough = { name: 'passthrough', check: () => ({ allowed: true }) };
  const rebased = ConfigRebase.forWorkspace(
    {
      workspaceRoot: '/old/root',
      sandbox,
      elevatedSandbox: passthrough,
    } as unknown as ResolvedConfig,
    '/new/root',
  );
  const record = rebased as unknown as Record<string, unknown>;
  assert.deepEqual(rescoped, ['/new/root'], '沙箱必须按新根 rescope');
  assert.equal((record['sandbox'] as { readonly root?: string }).root, '/new/root');
  assert.equal('elevatedSandbox' in record, false, '不支持 rescope 的沙箱不得把旧边界带过去');
});

// ---------------------------------------------------------------------------
// Skill 签名 + Asset 编解码/安装器
// ---------------------------------------------------------------------------

const skillFixture = [
  { name: 'beta-skill', description: 'b', instructions: 'ib', tags: ['z', 'a'] },
  { name: 'alpha-skill', description: 'a', instructions: 'ia' },
];

test('SkillManifestSigner：canonical 确定性（按 name 排序 + tags 排序）+ sign/verify roundtrip', () => {
  const reordered = [skillFixture[1]!, skillFixture[0]!];
  assert.equal(
    SkillManifestSigner.canonical(skillFixture),
    SkillManifestSigner.canonical(reordered),
  );
  assert.match(SkillManifestSigner.canonical(skillFixture), /"alpha-skill"/u);
  // tags 排序：z 在前输入也规范化为 a,z。
  assert.match(SkillManifestSigner.canonical(skillFixture), /"a","z"/u);

    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const signed = SkillManifestSigner.sign(skillFixture, privatePem);
  assert.equal(signed.version, 1);
  assert.ok(SkillManifestSigner.isSigned(signed));
  // R4/p09-5：可信公钥必填（缺省「用包内公钥自签即通过」已删除）；只验完整性必须显式命名。
  assert.equal(SkillManifestSigner.verifyIntegrityOnly(signed), true);
  assert.equal(SkillManifestSigner.verify(signed, publicPem), true);
  assert.equal(SkillManifestSigner.verify(signed, '-----BEGIN PUBLIC KEY-----wrong'), false);
  assert.equal(SkillManifestSigner.verify(signed, ''), false, '空可信公钥不得放行');
  // 篡改清单即验签失败（只验完整性同样失败）。
  const tampered = { ...signed, skills: [{ ...skillFixture[0]!, description: 'hacked' }] };
  assert.equal(SkillManifestSigner.verify(tampered, publicPem), false);
  assert.equal(SkillManifestSigner.verifyIntegrityOnly(tampered), false);
  // 形状判别负例。
  assert.equal(SkillManifestSigner.isSigned({ version: 1, skills: [] }), false);
  assert.equal(SkillManifestSigner.isSigned(null), false);
});

test('AssetPackCodec：encode→decode roundtrip + 验签三分类（ok/tampered/unsigned）+ 容器误读显式报错', () => {
  const identity = new Ed25519AgentIdentity();
  const manifest = {
    format: 'attestkern-asset-pack' as const,
    version: 1 as const,
    name: 'demo-pack',
    publisher: { runtimeId: 'pending', publicKeySsh: '' },
    issuedAt: '2026-11-07T00:00:00.000Z',
    assets: [
      {
        schemaKind: 'demo-op',
        name: 'demo-op',
        asset: { name: 'demo-op', factor: 2 },
      },
    ],
  };
  const signedManifest = AssetPackCodec.sign(manifest, identity);
  const verdict = AssetPackCodec.verify(signedManifest);
  assert.equal(verdict.ok, true);
  if (verdict.ok) assert.equal(verdict.signed, true);

  const bytes = AssetPackCodec.encode(signedManifest);
  const decoded = AssetPackCodec.decode(bytes);
  assert.deepEqual(AssetPackCodec.canonicalPayload(decoded), AssetPackCodec.canonicalPayload(signedManifest));

  // 篡改资产 ⇒ 验签失败（bad-signature）。
  const tampered = {
    ...decoded,
    assets: [{ ...decoded.assets[0]!, asset: { name: 'demo-op', factor: 999 } }],
  };
  const tamperedVerdict = AssetPackCodec.verify(tampered);
  assert.equal(tamperedVerdict.ok, false);
  if (!tamperedVerdict.ok) assert.equal(tamperedVerdict.reason, 'bad-signature');

  // 未签名 ⇒ 'unsigned'；格式不符 ⇒ 显式 reason。
  const unsigned = { ...signedManifest, signature: '' };
  const unsignedVerdict = AssetPackCodec.verify(unsigned);
  assert.equal(unsignedVerdict.ok, false);
  if (!unsignedVerdict.ok) assert.equal(unsignedVerdict.reason, 'unsigned');
  const wrongFormat = { ...signedManifest, format: 'other' } as unknown as typeof signedManifest;
  const wrongVerdict = AssetPackCodec.verify(wrongFormat);
  assert.equal(wrongVerdict.ok, false);

  // 容器误读：插件包（bundle.json）喂进来显式报错，绝不 sniffing。
  const pluginBytes = Zip.zipStore([{ name: 'bundle.json', data: Buffer.from('{}', 'utf8') }]);
  assert.throws(() => AssetPackCodec.decode(pluginBytes), /asset-pack\.json/u);
  assert.throws(() => AssetPackCodec.decode(Zip.zipStore([])), /不是资产包/u);
});

/** 内存注册表替身（SkillPort + 资产注册面最小实现）。 */
class FakeRegistry {
  public readonly records = new Map<string, CapabilityRecord>();
  public readonly skills = new Map<string, Skill>();
  public failOnPut: string | undefined;
  public register(skill: Skill): void {
    this.skills.set(skill.name, skill);
  }
  public replace(skill: Skill): void {
    this.skills.set(skill.name, skill);
  }
  public list(): readonly Skill[] {
    return [...this.skills.values()];
  }
  public get(name: string): Skill | undefined {
    return this.skills.get(name);
  }
  public match(): readonly Skill[] {
    return [];
  }
  public composeByTwist(a: Skill): Skill {
    return a;
  }
  public put(record: CapabilityRecord): void {
    if (this.failOnPut !== undefined && record.schemaKind === this.failOnPut) {
      throw new Error('simulated registry outage');
    }
    this.records.set(FakeRegistry.nameOf(record), record);
  }
  public remove(name: string): boolean {
    return this.records.delete(name);
  }
  public recordOf(name: string): CapabilityRecord | undefined {
    return this.records.get(name);
  }
  public recordsOfKind(kind: string): readonly CapabilityRecord[] {
    return [...this.records.values()].filter((record) => record.schemaKind === kind);
  }
  public setGovernance(name: string, patch: Record<string, unknown>): CapabilityRecord {
    const record = this.records.get(name)!;
    const updated = { ...record, governance: { ...record.governance, ...patch } } as CapabilityRecord;
    this.records.set(name, updated);
    return updated;
  }
  private static nameOf(record: CapabilityRecord): string {
    const name = (record.asset as { readonly name?: unknown }).name;
    return typeof name === 'string' ? name : '(anonymous)';
  }
}

/** 内存类型注册表替身（单一 demo-op 类型）。 */
class FakeSchemas {
  public readonly demo: CapabilitySchema = {
    kind: 'demo-op',
    version: 1,
    validate: (asset: unknown) => {
      const rec = asset as { name?: unknown };
      return typeof rec?.name === 'string' && rec.name.length > 0
        ? { ok: true }
        : { ok: false, reason: '缺 name' };
    },
    evalContract: () => () => 1,
    defaultTrustTier: 'evolved',
    defaultIsolation: 'vm',
    ledgerSemantics: { chain: 'promotion', snapshot: 'registry-full' },
  };
  public register(): void {}
  public schemaOf(kind: string): CapabilitySchema {
    if (kind === 'demo-op') return this.demo;
    throw new Error(`unknown kind ${kind}`);
  }
  public has(kind: string): boolean {
    return kind === 'demo-op';
  }
}

/** 内存台账替身。 */
class FakeLedger {
  public readonly entries: { name: string; action: string }[] = [];
  public snapshotBefore(): number {
    return 0;
  }
  public append(promotion: { name: string; action?: string }): number {
    this.entries.push({ name: promotion.name, action: promotion.action ?? 'promote' });
    return this.entries.length;
  }
  public rollback(): { skills: readonly Skill[] } {
    return { skills: [] };
  }
  public verify(): { ok: boolean } {
    return { ok: true };
  }
  public list(): readonly unknown[] {
    return this.entries;
  }
}

/** 构造一份已签名、含单个资产的包字节。 */
const signedPackBytes = (identity: Ed25519AgentIdentity, assetName: string, governance?: Record<string, unknown>): Buffer => {
  const manifest = {
    format: 'attestkern-asset-pack' as const,
    version: 1 as const,
    name: 'pack',
    publisher: { runtimeId: 'pending', publicKeySsh: '' },
    issuedAt: '2026-11-07T00:00:00.000Z',
    assets: [
      {
        schemaKind: 'demo-op',
        name: assetName,
        asset: { name: assetName },
        ...(governance === undefined ? {} : { governance }),
      },
    ],
  };
  return AssetPackCodec.encode(AssetPackCodec.sign(manifest, identity));
};

/** 断言失败报告并取出拒装原因（InstallReport 是扁平接口，ok 不构成判别收窄）。 */
const reasonOf = (report: { readonly ok: boolean; readonly rejectedReason?: string | undefined }): string => {
  assert.equal(report.ok, false);
  return report.rejectedReason ?? '(missing rejectedReason)';
};

test('AssetPackInstaller：五步流水线 happy path（验签→预检→入册→入账→报告）', async () => {
  const registry = new FakeRegistry();
  const ledger = new FakeLedger();
  const installer = new AssetPackInstaller({
    registry: registry as unknown as CapabilityRegistryPort,
    schemas: new FakeSchemas() as unknown as CapabilitySchemaRegistryPort,
    ledger: ledger as unknown as PromotionLedgerPort,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
    now: () => '2026-11-07T00:00:00.000Z',
  });
  const report = await installer.install({
    bytes: signedPackBytes(new Ed25519AgentIdentity(), 'op-a'),
    requireSignature: true,
  });
  assert.equal(report.ok, true);
  if (report.ok) {
    assert.deepEqual(report.installed, ['op-a']);
    assert.equal(report.ledgerSeq, 1);
    assert.equal(report.unsigned, undefined);
  }
  assert.equal(registry.recordsOfKind('demo-op').length, 1);
  assert.deepEqual(ledger.entries.map((e) => e.action), ['pack-install']);
  const metadata = installer.metadataFor('demo-op');
  assert.equal(metadata?.kind, 'demo-op');
  assert.equal(metadata?.assets.length, 1);
});

test('AssetPackInstaller：无签名严格拒 / 无台账拒 / 重名拒 / 档位放宽拒', async () => {
  const publisher = new Ed25519AgentIdentity();
  const schemas = new FakeSchemas() as unknown as CapabilitySchemaRegistryPort;

  // 未签名包 + requireSignature（缺省 true）⇒ 拒。
  const unsignedManifest = {
    format: 'attestkern-asset-pack' as const,
    version: 1 as const,
    name: 'p',
    publisher: { runtimeId: publisher.runtimeId(), publicKeySsh: publisher.publicKeySsh() },
    issuedAt: '2026-11-07T00:00:00.000Z',
    assets: [{ schemaKind: 'demo-op', name: 'op-x', asset: { name: 'op-x' } }],
  };
  const noLedger = new AssetPackInstaller({
    registry: new FakeRegistry() as unknown as CapabilityRegistryPort,
    schemas,
  });
  const unsignedReport = await noLedger.install({ bytes: AssetPackCodec.encode(unsignedManifest) });
  assert.equal(unsignedReport.ok, false);
  assert.match(reasonOf(unsignedReport), /验签未通过/u);

  // 有签名但无台账 ⇒ 拒（无账不生效）。
  const signedNoLedger = new AssetPackInstaller({
    registry: new FakeRegistry() as unknown as CapabilityRegistryPort,
    schemas,
  });
  const noLedgerReport = await signedNoLedger.install({ bytes: signedPackBytes(publisher, 'op-y') });
  assert.equal(noLedgerReport.ok, false);
  assert.match(reasonOf(noLedgerReport), /台账/u);

  // 已存在重名 ⇒ 拒。
  const registry = new FakeRegistry();
  const withLedger = new AssetPackInstaller({
    registry: registry as unknown as CapabilityRegistryPort,
    schemas,
    ledger: new FakeLedger() as unknown as PromotionLedgerPort,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  await withLedger.install({ bytes: signedPackBytes(publisher, 'op-z') });
  const dupReport = await withLedger.install({ bytes: signedPackBytes(publisher, 'op-z') });
  assert.equal(dupReport.ok, false);
  assert.match(reasonOf(dupReport), /已存在/u);

  // 信任档放宽请求（evolved 下限请求 core）⇒ 拒。
  const loosenReport = await withLedger.install({
    bytes: signedPackBytes(publisher, 'op-w', { trustTier: 'core' }),
  });
  assert.equal(loosenReport.ok, false);
  assert.match(reasonOf(loosenReport), /只可收紧/u);
});

test('AssetPackInstaller：写入期失败补偿撤销（账上不留假记录）', async () => {
  const registry = new FakeRegistry();
  registry.failOnPut = 'demo-op';
  const ledger = new FakeLedger();
  const installer = new AssetPackInstaller({
    registry: registry as unknown as CapabilityRegistryPort,
    schemas: new FakeSchemas() as unknown as CapabilitySchemaRegistryPort,
    ledger: ledger as unknown as PromotionLedgerPort,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  const report = await installer.install({
    bytes: signedPackBytes(new Ed25519AgentIdentity(), 'op-fail'),
  });
  assert.equal(report.ok, false);
  assert.match(reasonOf(report), /撤销/u);
  assert.equal(registry.records.size, 0);
  assert.equal(ledger.entries.length, 0);
});

// ---------------------------------------------------------------------------
// 核心循环/观测补全（InterjectionClassifier / CacheHitRateWatch / CacheMissAttributionAnalyst）
// ---------------------------------------------------------------------------

test('InterjectionClassifier：六步判定顺序（打断 > 关联 > 短确认 > 词面重合 > 新话题）', () => {
  const context = ['帮我把登录页的按钮改成蓝色', '好的，我改一下登录页按钮颜色'];
  // 空文本 = 附件补充。
  assert.deepEqual(InterjectionClassifier.classify('', context), {
    related: true, reason: 'attachment-only', score: 0,
  });
  // 打断词最高优先级（即便含关联词）。
  const interrupt = InterjectionClassifier.classify('算了 别做了 继续也没用', context);
  assert.equal(interrupt.related, false);
  assert.equal(interrupt.reason, 'interrupt-marker');
  // 强关联词命中。
  const related = InterjectionClassifier.classify('不对 应该先跑测试再提交', context);
  assert.equal(related.related, true);
  assert.equal(related.reason, 'related-marker');
  // 短确认。
  const ack = InterjectionClassifier.classify('好的', context);
  assert.deepEqual(ack, { related: true, reason: 'acknowledgement', score: 0 });
  // 词面重合（与上下文共享话题双字）。
  const overlap = InterjectionClassifier.classify('登录页按钮的事件处理代码在哪里', context);
  assert.equal(overlap.related, true);
  assert.equal(overlap.reason, 'lexical-overlap');
  // 全是标点/停用词：宁可并入不误杀。
  assert.equal(InterjectionClassifier.classify('。。。', context).related, true);
  // 真正的新话题。
  const novel = InterjectionClassifier.classify('帮我写一首关于秋天的诗', context);
  assert.equal(novel.related, false);
  assert.equal(novel.reason, 'new-topic');
});

test('InterjectionClassifier：contextOf 只取 user/assistant 文本并限量截断', () => {
  const events: SessionEvent[] = [
    { id: '1', type: 'system', sessionId: 's', timestamp: 't', payload: { content: 'system-noise' } },
    { id: '2', type: 'user', sessionId: 's', timestamp: 't', payload: { content: 'first message' } },
    { id: '3', type: 'tool_call', sessionId: 's', timestamp: 't', payload: { content: 'tool-noise' } },
    { id: '4', type: 'assistant', sessionId: 's', timestamp: 't', payload: { content: 'reply text' } },
    { id: '5', type: 'user', sessionId: 's', timestamp: 't', payload: { content: 'x'.repeat(3000) } },
  ];
  const context = InterjectionClassifier.contextOf(events, 2);
  assert.equal(context.length, 2);
  assert.equal(context[0], 'reply text'); // 最近的在前（返回按时间正序 → 倒数第二条）
  assert.equal(context[1]?.length, 2000); // 单条截断
  // 非字符串 content / 缺失 = 跳过。
  assert.deepEqual(
    InterjectionClassifier.contextOf([{ id: '9', type: 'user', sessionId: 's', timestamp: 't', payload: { content: 42 } }]),
    [],
  );
});

test('CacheMissAttributionAnalyst：固定优先级七分支（not-reported > hit > cold > rewrite > ttl > unknown）', () => {
  // ① 端点未上报（有/无 reportedCalls 两种文案）。
  const missing = CacheMissAttributionAnalyst.attribute({ promptTokens: 100 });
  assert.equal(missing.cause, 'not-reported');
  const noCalls = CacheMissAttributionAnalyst.attribute({ promptTokens: 100, reportedCalls: 0 });
  assert.equal(noCalls.cause, 'not-reported');
  assert.match(noCalls.reason, /0 次/u);
  // ② 有命中。
  const hit = CacheMissAttributionAnalyst.attribute({ promptTokens: 100, cachedPromptTokens: 40 });
  assert.equal(hit.cause, 'hit');
  assert.match(hit.reason, /40\/100/u);
  // ③ 冷启动。
  const cold = CacheMissAttributionAnalyst.attribute({ promptTokens: 100, cachedPromptTokens: 0 });
  assert.equal(cold.cause, 'cold-start');
  // ④ 前缀被打断（本机可控优先于 TTL）。
  const rewrite = CacheMissAttributionAnalyst.attribute({
    promptTokens: 100, cachedPromptTokens: 0, prefixReuseRatio: 0.5, gapMs: 999_999,
  });
  assert.equal(rewrite.cause, 'prefix-rewrite');
  // ⑤ TTL 过期。
  const expired = CacheMissAttributionAnalyst.attribute({
    promptTokens: 100, cachedPromptTokens: 0, prefixReuseRatio: 0.99, gapMs: 999_999,
  });
  assert.equal(expired.cause, 'ttl-expired');
  // ⑥ 信号不全不得冒充"前缀稳定"。
  const incomplete = CacheMissAttributionAnalyst.attribute({
    promptTokens: 100, cachedPromptTokens: 0, prefixReuseRatio: 0.99,
  });
  assert.equal(incomplete.cause, 'unknown');
  assert.match(incomplete.reason, /请求间隔/u);
  // ⑦ 全信号正常但没命中。
  const external = CacheMissAttributionAnalyst.attribute({
    promptTokens: 100, cachedPromptTokens: 0, prefixReuseRatio: 0.99, gapMs: 1000,
  });
  assert.equal(external.cause, 'unknown');
  assert.match(external.reason, /本机可控面/u);
});

test('CacheMissAttributionAnalyst：attributeFromTexts 复用 PrefixStability 唯一实现', () => {
  const rewritten = CacheMissAttributionAnalyst.attributeFromTexts('stable prefix AAAAA', 'totally different', {
    promptTokens: 50,
    cachedPromptTokens: 0,
  });
  assert.equal(rewritten.cause, 'prefix-rewrite');
  const stable = CacheMissAttributionAnalyst.attributeFromTexts('same stable prompt', 'same stable prompt', {
    promptTokens: 50,
    cachedPromptTokens: 0,
    gapMs: 1000,
  });
  assert.equal(stable.cause, 'unknown'); // 前缀稳定 + 间隔在 TTL 内 ⇒ 本机不可控面
});

test('CacheHitRateWatch：判定边界（分母/样本数/阈值/无读数）+ env 阈值口径', () => {
  const watch = new CacheHitRateWatch(50);
  const base = { promptTokens: 10_000, cachedPromptTokens: 1_000, calls: 5 };
  // 无读数 / 无分母 / 样本不足 / 达标 = 静默。
  assert.equal(watch.evaluate({ ...base, hitRate: undefined }), undefined);
  assert.equal(watch.evaluate({ ...base, promptTokens: 0, hitRate: 0 }), undefined);
  assert.equal(watch.evaluate({ ...base, calls: 4, hitRate: 0 }), undefined);
  assert.equal(watch.evaluate({ ...base, hitRate: 80 }), undefined);
  // 坍塌 = 判定详情（含分因透传）。
  const breach = watch.evaluate({
    ...base,
    hitRate: 3.2,
    attribution: { cause: 'prefix-rewrite', reason: '调用方算好的结论' },
  });
  assert.equal(breach?.cause, 'prefix-rewrite');
  assert.equal(breach?.threshold, 50);
  assert.equal(breach?.event, 'model.cache.lowHitRate');
  // 非有限 hitRate 静默。
  assert.equal(watch.evaluate({ ...base, hitRate: Number.NaN }), undefined);

  // env 阈值：未配置=50；空串=50；非法=50；合法值生效。
  const key = 'ATTESTKERN_CACHE_HIT_WARN';
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(CacheHitRateWatch.thresholdFromEnv(), 50);
    process.env[key] = '   ';
    assert.equal(CacheHitRateWatch.thresholdFromEnv(), 50);
    process.env[key] = 'not-a-number';
    assert.equal(CacheHitRateWatch.thresholdFromEnv(), 50);
    process.env[key] = '120';
    assert.equal(CacheHitRateWatch.thresholdFromEnv(), 50);
    process.env[key] = '72';
    assert.equal(CacheHitRateWatch.thresholdFromEnv(), 72);
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
});

test('CacheHitRateWatch：inspect 发日志不阻断（分因缺省时走自动归因）', () => {
  const watch = new CacheHitRateWatch(50);
  // 自动归因路径：未上报缓存字段 ⇒ not-reported（"假读数"≠"没命中"）。
  const breach = watch.inspect({
    promptTokens: 10_000,
    cachedPromptTokens: 0,
    calls: 9,
    hitRate: 0,
    cachedPromptTokensReported: undefined,
  });
  assert.equal(breach?.cause, 'not-reported');
});
