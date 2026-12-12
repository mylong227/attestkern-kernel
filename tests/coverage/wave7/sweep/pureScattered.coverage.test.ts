/**
 * wave7 清扫 · 散落纯逻辑一批（全部无网络、无真实外部进程；加密只用临时目录 + attestkern-cov-z- 前缀）：
 *
 * - `TimeDecay`：记忆时间衰减的边界（非法时间 / 非正半衰期 / 未到年龄 / 过期过滤 / 不可信惩罚夹取）；
 * - `CancelledError`：取消异常的文案、跨 realm 识别与 `AbortSignal.reason` 还原；
 * - `PrefixStability`：字节级公共前缀与复用率（实例与静态门面同口径）；
 * - `AesGcmTextCodec`：主密钥级联（环境变量 / 密钥文件生成 / 空文件回落 / 无源 fail-closed）与旧格式解密；
 * - `EvidenceLedger`：证据摘要、完成证据与引用判定的事件投影（含孤儿结果与失败结果）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { AesGcmTextCodec } from '../../../../src/kernel/adapters/memory/aesGcmTextCodec.ts';
import { TimeDecay } from '../../../../src/kernel/adapters/memory/timeDecay.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { PrefixStability } from '../../../../src/kernel/context/prefixStability.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { EvidenceLedger } from '../../../../src/kernel/core/evidenceLedger.ts';
import { AesGcmSealer } from '../../../../src/kernel/util/aesGcmSealer.ts';
import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-z-codec-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一条记忆事实。 */
const factOf = (overrides: Partial<MemoryFact> = {}): MemoryFact => ({
  id: 'f1',
  text: '事实文本',
  importance: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  sessionId: 'sess-1',
  source: 'tool',
  ...overrides,
});

let seq = 0;

/** 造会话事件（工具调用 / 结果）。 */
const eventOf = (type: SessionEvent['type'], payload: unknown): SessionEvent => {
  seq += 1;
  return {
    id: `e-${String(seq)}`,
    type,
    sessionId: 'sess-1',
    timestamp: '2026-12-06T00:00:00.000Z',
    seq,
    payload: payload as SessionEvent['payload'],
  };
};

test('TimeDecay：非法/未来/非正半衰期不衰减，正常年龄按半衰期减半', () => {
  const now = Date.parse('2026-12-06T00:00:00.000Z');
  assert.equal(TimeDecay.decayFactor('not-a-date', now, 7), 1, '非法时间不衰减');
  assert.equal(TimeDecay.decayFactor('2026-12-01T00:00:00.000Z', now, 0), 1, '非正半衰期不衰减');
  assert.equal(TimeDecay.decayFactor('2026-12-07T00:00:00.000Z', now, 7), 1, '未来事实不衰减');
  const halfLife = TimeDecay.decayFactor('2026-11-29T00:00:00.000Z', now, 7);
  assert.ok(halfLife > 0.4 && halfLife < 0.6, '一个半衰期约衰减一半');
  assert.equal(TimeDecay.decayFactor('2026-12-06T00:00:00.000Z', now, 7), 1, '同龄不衰减');
});

test('TimeDecay：isExpired 只认可解析且到点的 expiresAt', () => {
  const now = Date.parse('2026-12-06T00:00:00.000Z');
  assert.equal(TimeDecay.isExpired(factOf(), now), false, '无 expiresAt 未失效');
  assert.equal(TimeDecay.isExpired(factOf({ expiresAt: 'not-a-date' }), now), false, '不可解析未失效');
  assert.equal(TimeDecay.isExpired(factOf({ expiresAt: '2026-12-05T00:00:00.000Z' }), now), true);
  assert.equal(TimeDecay.isExpired(factOf({ expiresAt: '2026-12-07T00:00:00.000Z' }), now), false);
});

test('TimeDecay：rankWithDecay 过滤过期、按衰减得分降序、惩罚夹取到 0..1、k 非正返回空', () => {
  const now = Date.parse('2026-12-06T00:00:00.000Z');
  const fresh = factOf({ id: 'fresh', createdAt: '2026-12-05T00:00:00.000Z' });
  const old = factOf({ id: 'old', createdAt: '2026-06-01T00:00:00.000Z' });
  const expired = factOf({ id: 'expired', expiresAt: '2026-12-01T00:00:00.000Z' });
  const untrusted = factOf({
    id: 'untrusted',
    createdAt: '2026-12-05T00:00:00.000Z',
    trust: 'untrusted',
  });
  const items = [
    { fact: old, score: 10 },
    { fact: fresh, score: 1 },
    { fact: expired, score: 100 },
    { fact: untrusted, score: 1 },
  ];
  assert.deepEqual(
    TimeDecay.rankWithDecay(items, now, 30, 3).map((fact) => fact.id),
    ['fresh', 'untrusted', 'old'],
    '过期被过滤；不可信按 1 倍不惩罚时并列按稳定序',
  );
  assert.deepEqual(
    TimeDecay.rankWithDecay(items, now, 30, 3, 0.5).map((fact) => fact.id),
    ['fresh', 'untrusted', 'old'],
    '不可信惩罚 0.5 后仍靠衰减得分排位',
  );
  assert.deepEqual(
    TimeDecay.rankWithDecay(items, now, 30, 3, 0).map((fact) => fact.id),
    ['fresh', 'old', 'untrusted'],
    '惩罚夹取到 0 后不可信排最后',
  );
  const clamped = TimeDecay.rankWithDecay(items, now, 30, 3, -3);
  assert.deepEqual(clamped.map((fact) => fact.id), ['fresh', 'old', 'untrusted'], '负惩罚夹取到 0');
  assert.deepEqual(
    TimeDecay.rankWithDecay(items, now, 30, 3, 9).map((fact) => fact.id),
    ['fresh', 'untrusted', 'old'],
    '惩罚系数超过 1 被夹取为 1',
  );
  assert.deepEqual(TimeDecay.rankWithDecay(items, now, 30, 0), [], 'k=0 不返回');
  assert.deepEqual(TimeDecay.rankWithDecay(items, now, 30, -2), [], 'k 为负按 0 处理');
  assert.deepEqual(
    TimeDecay.rankWithDecay(items, now, 30, 2, Number.NaN).map((fact) => fact.id),
    ['fresh', 'untrusted'],
    '非有限惩罚按 1（不惩罚）',
  );
});

test('CancelledError：文案分用户/其它原因，跨 realm 用 name 识别，reason 原样保留', () => {
  const user = new CancelledError('user');
  assert.equal(user.name, 'CancelledError');
  assert.equal(user.message, '已取消（用户中断）');
  assert.equal(user.reason, 'user');
  assert.ok(user instanceof Error);

  const timeout = new CancelledError('timeout');
  assert.match(timeout.message, /timeout/u);
  const custom = new CancelledError({ custom: '上层要停' });
  assert.match(custom.message, /上层要停/u, '对象原因走 describeReason 的 custom 分支');

  assert.equal(CancelledError.is(timeout), true);
  assert.equal(CancelledError.is({ name: 'CancelledError' }), true, '跨包同形错误按 name 认');
  assert.equal(CancelledError.is({ name: 'AbortError' }), false);
  assert.equal(CancelledError.is(null), false);
  assert.equal(CancelledError.is('CancelledError'), false);
});

test('CancelledError.reasonOf：认五类字符串 / custom 对象，未知形状兜底 user', () => {
  assert.equal(CancelledError.reasonOf(AbortSignal.abort('timeout')), 'timeout');
  assert.equal(CancelledError.reasonOf(AbortSignal.abort('loop-guard')), 'loop-guard');
  assert.equal(CancelledError.reasonOf(AbortSignal.abort('shutdown')), 'shutdown');
  assert.equal(CancelledError.reasonOf(AbortSignal.abort('parent')), 'parent');
  assert.deepEqual(CancelledError.reasonOf(AbortSignal.abort({ custom: '自定' })), { custom: '自定' });
  assert.equal(CancelledError.reasonOf(AbortSignal.abort()), 'user', '未知形状兜底 user');
  assert.equal(CancelledError.reasonOf(AbortSignal.abort({ custom: 1 })), 'user', 'custom 非字符串兜底');
});

test('PrefixStability：公共前缀长度与复用率（实例/静态同口径，空缓存视为全复用）', () => {
  const meter = new PrefixStability();
  assert.equal(meter.commonPrefixLength('abcdef', 'abcxyz'), 3);
  assert.equal(meter.commonPrefixLength('abc', 'abc'), 3);
  assert.equal(meter.commonPrefixLength('', 'abc'), 0);
  assert.equal(meter.prefixReuse('', 'anything'), 1, '空缓存前缀视为全复用');
  assert.equal(meter.prefixReuse('abcd', 'abzz'), 0.5);
  assert.equal(PrefixStability.commonPrefixLength('abc', 'abd'), 2, '静态门面委托默认实例');
  assert.equal(PrefixStability.prefixReuse('abcd', 'abcd'), 1);
  assert.equal(PrefixStability.prefixReuse('', 'x'), 1);
});

test('AesGcmTextCodec：环境变量密钥往返；旧格式（sha256 派生）密文仍可解', () => {
  const secret = 'cov-z-secret';
  KernelEnv.withSnapshot({ ...KernelEnv.current(), ATTESTKERN_MEMORY_KEY: secret }, () => {
    const codec = new AesGcmTextCodec();
    assert.equal(codec.name, 'aes-256-gcm');
    const payload = codec.encode('记忆明文');
    assert.notEqual(payload, '记忆明文');
    assert.equal(codec.decode(payload), '记忆明文');

    const legacyPayload = AesGcmSealer.seal('旧行', AesGcmSealer.legacyDerive(secret));
    assert.equal(codec.decode(legacyPayload), '旧行', 'scrypt 不匹配时回落到 legacy 派生');
    assert.throws(() => codec.decode('bad-format'), /密文格式损坏/u);
  });
});

test('AesGcmTextCodec：无环境变量时按 keyFile 生成 0600 密钥文件并复用；空文件回落 fail-closed', () => {
  const dir = makeTempDir();
  const keyFile = join(dir, 'nested', 'memory.key');
  const codec = new AesGcmTextCodec({ envVar: 'ATTESTKERN_COV_Z_ABSENT_KEY', keyFile });
  const payload = codec.encode('落盘密钥');
  const written = readFileSync(keyFile, 'utf8').trim();
  assert.equal(written.length, 64, '首次使用自动生成 32 字节 hex 密钥');
  assert.equal(codec.decode(payload), '落盘密钥');

  const emptyKeyFile = join(dir, 'empty.key');
  writeFileSync(emptyKeyFile, '   \n', 'utf8');
  const emptyCodec = new AesGcmTextCodec({ envVar: 'ATTESTKERN_COV_Z_ABSENT_KEY', keyFile: emptyKeyFile });
  assert.throws(
    () => emptyCodec.encode('x'),
    /已存在但读不出内容/u,
    '密钥文件为空时不得生成第二把密钥覆盖它',
  );

  // 2026-12-12 CR5：首次生成用独占创建（wx）；已存在且内容有效时**读取**而不是覆盖。
  const second = new AesGcmTextCodec({ envVar: 'ATTESTKERN_COV_Z_ABSENT_KEY', keyFile });
  assert.equal(second.decode(payload), '落盘密钥', '第二个实例必须复用同一把密钥');
  assert.equal(readFileSync(keyFile, 'utf8').trim(), written, '既有密钥不得被覆盖');
});

test('AesGcmTextCodec：既无环境变量也无 keyFile ⇒ fail-closed 抛错（不退回进程内随机密钥）', () => {
  KernelEnv.withSnapshot({ ...KernelEnv.current(), ATTESTKERN_MEMORY_KEY: '' }, () => {
    const codec = new AesGcmTextCodec();
    assert.throws(() => codec.encode('x'), /没有密钥源/u);
  });
});

test('EvidenceLedger：成功工具按名去重算证据，孤儿成功结果不算，全失败则无完成证据', () => {
  const empty = EvidenceLedger.summarize([]);
  assert.deepEqual(empty, {
    hasToolCalls: false,
    hasSuccessfulTool: false,
    hasToolResults: false,
    successfulTools: [],
    failedTools: 0,
  });
  assert.equal(EvidenceLedger.hasCompletionEvidence([]), true, '纯问答不惩罚');

  const events: SessionEvent[] = [
    eventOf('tool_call', { callId: 'c1', name: 'write_file' }),
    eventOf('tool_result', { callId: 'c1', ok: true, output: 'spill_ab12' }),
    eventOf('tool_call', { callId: 'c2', name: 'write_file' }),
    eventOf('tool_result', { callId: 'c2', ok: true, output: 'again' }),
    eventOf('tool_call', { callId: 'c3', name: 'read_file' }),
    eventOf('tool_result', { callId: 'c3', ok: false, error: 'boom' }),
    eventOf('tool_result', { callId: 'c4', ok: true, output: 'orphan' }),
  ];
  const summary = EvidenceLedger.summarize(events);
  assert.equal(summary.hasToolCalls, true);
  assert.equal(summary.hasSuccessfulTool, true);
  assert.deepEqual(summary.successfulTools, ['write_file'], '按工具名去重');
  assert.equal(summary.hasToolResults, true);
  assert.ok(summary.failedTools >= 1);
  assert.equal(EvidenceLedger.hasCompletionEvidence(events), true);

  const allFailed: SessionEvent[] = [
    eventOf('tool_call', { callId: 'c9', name: 'read_file' }),
    eventOf('tool_result', { callId: 'c9', ok: false, error: 'boom' }),
  ];
  assert.equal(EvidenceLedger.hasCompletionEvidence(allFailed), false, '有结果但全失败 ⇒ 无证据');
});

test('EvidenceLedger.citationVerdictOf：无文本/无文件写类成功放行，写类成功零引用判未通过', () => {
  assert.equal(EvidenceLedger.citationVerdictOf([], undefined).ok, true, '无文本不判');
  assert.equal(EvidenceLedger.citationVerdictOf([], 'done').ok, true, '无工具成功不判');

  const wrote: SessionEvent[] = [
    eventOf('tool_call', { callId: 'w1', name: 'write_file' }),
    eventOf('tool_result', { callId: 'w1', ok: true, output: 'spill_ab12' }),
  ];
  const rejected = EvidenceLedger.citationVerdictOf(wrote, 'done');
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason ?? '', /没有任何可复核引用/u);
  assert.match(rejected.reason ?? '', /write_file/u);

  assert.equal(EvidenceLedger.citationVerdictOf(wrote, '见 src/a.ts').ok, true, '路径即引用');
  assert.equal(EvidenceLedger.citationVerdictOf(wrote, '结果 spill_ab12 已落盘').ok, true, '真实结果 id 算引用');
  assert.equal(
    EvidenceLedger.citationVerdictOf(wrote, '结果 spill_zz99 已落盘').ok,
    false,
    '编造的结果 id 不算引用',
  );
  assert.equal(
    EvidenceLedger.citationVerdictOf(wrote, 'done', { workspaceChanged: true }).ok,
    false,
    'workspaceChanged 透传给判定',
  );
});
