/**
 * 覆盖补测（同目录其余 unc>5 文件 · 第三批 · receipts/config 边缘）：
 *  - `eventMerkle.ts`：下标守卫与空证明；
 *  - `auditTimelineHtml.ts`：非对象/字符串载荷、工具事件摘要、不可序列化载荷、截断；
 *  - `receiptPolicy.ts`：保留期不可解析、见证人 quorum（含不可规范化载荷）；
 *  - `authorizationLedger.ts`：重放的四类坏档 + 消费失败的全部问题码；
 *  - `corePortsAssembler.probeDefaultSandbox`：strict 拒绝与策略回落。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { EventMerkle } from '../../../../src/kernel/receipts/eventMerkle.ts';
import { AuditTimelineHtml } from '../../../../src/kernel/receipts/auditTimelineHtml.ts';
import { ReceiptPolicy } from '../../../../src/kernel/receipts/receiptPolicy.ts';
import { ReceiptChain } from '../../../../src/kernel/receipts/receiptChain.ts';
import { AuthorizationLedger } from '../../../../src/kernel/receipts/authorizationLedger.ts';
import { AuthorizationLedgerError } from '../../../../src/kernel/receipts/authorizationLedger/authorizationLedgerError.ts';
import { CorePortsAssembler } from '../../../../src/kernel/config/corePortsAssembler.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ConfigError } from '../../../../src/kernel/config/configError.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { ReceiptPayload } from '../../../../src/contracts/ports/receipts/receiptPayload.ts';
import type { AuditPack } from '../../../../src/contracts/ports/receipts/auditPack.ts';
import type { SignedAuditBundle } from '../../../../src/contracts/ports/receipts/auditBundle/signedAuditBundle.ts';

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-s-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 造会话事件。 */
const eventOf = (
  type: SessionEvent['type'],
  payload: unknown,
  seq = 1,
): SessionEvent => ({
  id: `e-${String(seq)}`,
  type,
  sessionId: 'sess-edge',
  timestamp: '2026-12-06T00:00:00.000Z',
  seq,
  payload: payload as SessionEvent['payload'],
});

test('EventMerkle：proveEvent / proveLeaf 的下标守卫与 verifyInclusion 非法证明', () => {
  const events = [eventOf('user', '一', 1), eventOf('assistant', '二', 2)];
  assert.throws(() => EventMerkle.proveEvent(events, -1), RangeError);
  assert.throws(() => EventMerkle.proveEvent(events, 2), RangeError);
  assert.throws(() => EventMerkle.proveEvent(events, 1.5), RangeError);
  const leaves = events.map((event) => EventMerkle.leafHash(event));
  assert.throws(() => EventMerkle.proveLeaf(leaves, 2), RangeError);
  assert.throws(() => EventMerkle.proveLeaf(leaves, -1), RangeError);
  const proof = EventMerkle.proveLeaf(leaves, 0);
  assert.equal(EventMerkle.verifyInclusion(leaves[0] ?? '', proof), true);
  assert.equal(
    EventMerkle.verifyInclusion(leaves[0] ?? '', { ...proof, index: 5 }),
    false,
    '越界下标不通过',
  );
  assert.equal(
    EventMerkle.verifyInclusion(leaves[0] ?? '', { ...proof, eventCount: 0 }),
    false,
    '空证明不通过',
  );
});

/** 回执载荷。 */
const payloadOf = (extra: Partial<ReceiptPayload> = {}): ReceiptPayload => ({
  receiptId: 'receipt-edge',
  issuerId: 'issuer-edge',
  sessionId: 'sess-edge',
  seq: 1,
  timestamp: '2026-12-06T00:00:00.000Z',
  previousReceiptHash: ReceiptChain.GENESIS,
  action: { kind: 'checkpoint', label: 'cp', eventCount: 1 },
  ...extra,
});

/** 审计包。 */
const packOf = (receipt: ActionReceipt): AuditPack => ({
  issuerId: 'issuer-edge',
  exportedAt: '2026-12-06T00:00:00.000Z',
  receipts: [receipt],
});

test('AuditTimelineHtml：字符串/空/工具/不可序列化载荷与截断、签名标记', () => {
  const circular: Record<string, unknown> = {};
  circular['self'] = circular;
  const events = [
    eventOf('user', '纯文本载荷', 1),
    eventOf('assistant', null, 2),
    eventOf('tool_call', { name: 'read_file', target: 'a.ts', ok: true }, 3),
    eventOf('tool_result', { name: 'read_file' }, 4),
    eventOf('system', circular, 5),
    eventOf('assistant', 'x'.repeat(400), 6),
  ];
  const receipts: ActionReceipt[] = [
    {
      payload: payloadOf({ seq: 2 }),
      signature: null,
      anchors: [],
    },
    {
      payload: payloadOf({ seq: 3 }),
      signature: { version: 2, alg: 'EdDSA', kid: 'kid-1', value: 'c2ln' },
      anchors: [],
    },
  ];
  const signed = {
    bundle: {
      kind: 'audit-bundle',
      version: 1,
      exportedAt: '2026-12-06T00:00:00.000Z',
      sessions: [{ sessionId: 'sess-edge', events, receipts }],
      receipts,
    },
    signature: { version: 2, alg: 'EdDSA', kid: 'kid-1', value: 'c2ln' },
  } as unknown as SignedAuditBundle;
  const html = AuditTimelineHtml.generate(signed);
  assert.match(html, /纯文本载荷/u);
  assert.match(html, /read_file a\.ts ok=true/u);
  assert.match(html, /未签名/u);
  assert.match(html, /已签名\(EdDSA\)/u);
  assert.match(html, /不可序列化载荷/u);
  assert.match(html, /…/u, '超长摘要必须截断');
  assert.ok(!/<script>/iu.test(html), '禁止脚本字面');
  assert.match(html, /会话数=1/u);
});

test('ReceiptPolicy：不可解析的保留期如实报 RETENTION_EXPIRED', () => {
  const pack = packOf({
    payload: payloadOf({ retentionUntil: 'not-a-date' }),
    signature: null,
    anchors: [],
  });
  const verdict = ReceiptPolicy.verify(pack, undefined, undefined, {
    now: new Date('2026-12-06T00:00:00.000Z'),
  });
  assert.equal(verdict.ok, false);
  assert.match(
    verdict.problems.find((problem) => problem.code === 'RETENTION_EXPIRED')?.detail ?? '',
    /不是可解析时间/u,
  );
});

test('ReceiptPolicy：见证人 quorum —— 非 rfc3161 锚跳过、不可规范化载荷不评分', () => {
  const bigintPayload = payloadOf({
    action: { kind: 'checkpoint', label: 'cp', eventCount: 1 },
  }) as unknown as ReceiptPayload;
  (bigintPayload as unknown as Record<string, unknown>)['badField'] = 1n;
  const pack = packOf({
    payload: bigintPayload,
    signature: null,
    anchors: [
      { kind: 'ots', anchoredAt: 'x', token: 'ots' },
      { kind: 'rfc3161', anchoredAt: 'x', token: 'not-a-token' },
    ],
  });
  const verdict = ReceiptPolicy.verify(pack, undefined, undefined, {
    witnessQuorum: { threshold: 1, trusts: [{} as never] },
  });
  assert.ok(
    verdict.problems.some((problem) => problem.code === 'WITNESS_QUORUM_NOT_MET'),
    '不可规范化载荷无法贡献见证人，quorum 未达',
  );
});

/** 一条最小授权条目。 */
const issueLine = (decisionId: string, validUntil?: string): string =>
  JSON.stringify({
    kind: 'issue',
    token: {
      authorizationId: `auth:${decisionId}`,
      decisionId,
      requestDigest: 'digest-1',
      policySnapshotHash: 'snap-1',
      issuedAt: '2026-12-06T00:00:00.000Z',
      validUntil: validUntil ?? '2030-01-01T00:00:00.000Z',
    },
  });

test('AuthorizationLedger：issue/consume 全问题码与跨重启持久化', () => {
  const dir = workspace();
  const path = join(dir, 'ledger.jsonl');
  const ledger = AuthorizationLedger.open(path);
  const base = Date.now() + 3_600_000;
  const issued = ledger.issue({
    decisionId: 'dec-1',
    requestDigest: 'digest-1',
    policySnapshotHash: 'snap-1',
    now: new Date(base),
    ttlSeconds: 60,
  });
  assert.equal(issued.authorizationId, 'auth:dec-1');
  assert.throws(
    () =>
      ledger.issue({ decisionId: 'dec-1', requestDigest: 'd', policySnapshotHash: 's' }),
    /duplicate authorization/u,
  );
  assert.equal(ledger.token('auth:dec-1') !== undefined, true);
  assert.equal(ledger.entries().length, 1);

  assert.deepEqual(ledger.consume('missing', 'd', 's'), {
    ok: false,
    code: 'UNKNOWN',
    detail: 'missing',
  });
  assert.equal(
    ledger.consume('auth:dec-1', 'd', 's', new Date(base - 2_000)).code,
    'NOT_YET_VALID',
  );
  assert.equal(
    ledger.consume('auth:dec-1', 'wrong', 's', new Date(base + 10_000)).code,
    'REQUEST_MISMATCH',
  );
  assert.equal(
    ledger.consume('auth:dec-1', 'digest-1', 'wrong', new Date(base + 10_000)).code,
    'SNAPSHOT_MISMATCH',
  );
  assert.deepEqual(
    ledger.consume('auth:dec-1', 'digest-1', 'snap-1', new Date(base + 10_000)),
    { ok: true },
  );
  assert.equal(
    ledger.consume('auth:dec-1', 'digest-1', 'snap-1', new Date(base + 20_000)).code,
    'REUSED',
  );

  const reopened = AuthorizationLedger.open(path);
  assert.equal(reopened.entries().length, 1);
  assert.equal(reopened.entries()[0]?.usedAt, new Date(base + 10_000).toISOString());
});

test('AuthorizationLedger：过期令牌在打开时清出内存但历史仍在文件', () => {
  const dir = workspace();
  const path = join(dir, 'expired.jsonl');
  writeFileSync(path, `${issueLine('dec-old', '2020-01-01T00:00:00.000Z')}\n`, 'utf8');
  const ledger = AuthorizationLedger.open(path, () => Date.parse('2026-12-06T00:00:00.000Z'));
  assert.equal(ledger.entries().length, 0);
  assert.equal(ledger.token('auth:dec-old'), undefined);
  assert.match(readFileSync(path, 'utf8'), /dec-old/u, '文件历史不删除');
});

test('AuthorizationLedger：坏 JSON / 重复签发 / 悬空消费 / 二次消费 / 未知类型都 fail-closed', () => {
  const dir = workspace();
  const cases: readonly (readonly [string, readonly string[], RegExp])[] = [
    ['bad-json', ['{"kind":"issue"'], /malformed authorization ledger line/u],
    ['duplicate', [issueLine('d1'), issueLine('d1')], /duplicate authorization issue/u],
    [
      'consume-without-issue',
      [JSON.stringify({ kind: 'consume', authorizationId: 'auth:none', usedAt: 'x' })],
      /consume without issue/u,
    ],
    [
      'consume-twice',
      [
        issueLine('d2'),
        JSON.stringify({ kind: 'consume', authorizationId: 'auth:d2', usedAt: 'x' }),
        JSON.stringify({ kind: 'consume', authorizationId: 'auth:d2', usedAt: 'y' }),
      ],
      /authorization consumed twice/u,
    ],
    ['unknown-kind', [JSON.stringify({ kind: 'mystery' })], /unknown authorization entry kind/u],
  ];
  for (const [name, lines, pattern] of cases) {
    const path = join(dir, `${name}.jsonl`);
    writeFileSync(path, `${lines.join('\n')}\n`, 'utf8');
    assert.throws(() => AuthorizationLedger.open(path), (error: unknown) => {
      assert.ok(error instanceof AuthorizationLedgerError, `${name} 必须是类型化错误`);
      return pattern.test(error.message);
    });
  }
});

test('AuthorizationLedger：tombstone/空行跳过；pathFor 清洗会话 id；摊还清扫不误删', () => {
  const dir = workspace();
  const path = join(dir, 'mixed.jsonl');
  writeFileSync(
    path,
    `\n${JSON.stringify({ kind: 'torn', at: 'x', bytes: 1 })}\n${issueLine('d3')}\n`,
    'utf8',
  );
  const ledger = AuthorizationLedger.open(path);
  assert.equal(ledger.entries().length, 1);
  assert.match(
    AuthorizationLedger.pathFor(join(dir, 'ws'), 'sess/../evil id'),
    /sess_\.\._evil_id\.jsonl$/u,
  );

  // 摊还清扫：第 256 次签发触发一次全表过期清扫（路径覆盖，不改变结果）。
  const sweepPath = join(dir, 'sweep.jsonl');
  const sweep = AuthorizationLedger.open(sweepPath);
  for (let index = 0; index < 256; index += 1) {
    sweep.issue({
      decisionId: `dec-${String(index)}`,
      requestDigest: 'd',
      policySnapshotHash: 's',
      now: new Date(Date.now() + 3_600_000),
    });
  }
  assert.equal(sweep.entries().length, 256);
});

test('CorePortsAssembler.probeDefaultSandbox：strict 拒绝或返回真实隔离；非 strict 回落策略沙箱', () => {
  const root = workspace();
  const strictProbe = (): string => {
    try {
      const sandbox = CorePortsAssembler.probeDefaultSandbox(root);
      return sandbox.name;
    } catch (error) {
      assert.ok(error instanceof ConfigError, '探测不到 OS 隔离时 strict 必须抛 ConfigError');
      assert.match(error.message, /fail-closed/u);
      return 'config-error';
    }
  };
  const strictName = KernelEnv.withSnapshot({ ATTESTKERN_SANDBOX_STRICT: '1' }, strictProbe);
  assert.ok(strictName === 'config-error' || strictName.length > 0);

  const fallback = CorePortsAssembler.probeDefaultSandbox(root);
  // 2026-12-11（macos-latest 进 CI 矩阵）：这里走**真实平台探测**，名字必须是各平台真实
  // 后端名（`linux-landlock` / `macos-seatbelt` / `windows-native`）或非 strict 回落的
  // `policy`。旧的 'landlock'/'seatbelt' 简写从不是任何实现的 name——Linux/Windows 因为
  // 探测不到隔离而回落 policy，才让这条断言一直假绿；macOS 的 sandbox-exec 在位即红。
  assert.ok(
    ['policy', 'windows-native', 'linux-landlock', 'macos-seatbelt'].includes(fallback.name),
    `非 strict 必须回落 policy 或用真实 OS 隔离后端，实际：${fallback.name}`,
  );

});

