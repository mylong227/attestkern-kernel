import assert from 'node:assert/strict';
import { test } from 'vitest';
import { closeSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog } from '../../src/kernel/receipts/auditLog.ts';

test('AuditLog：追加、重启续链、sidecar 与完整性校验', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-log-'));
  try {
    const path = join(root, 'audit.log');
    const first = new AuditLog({ path, durable: true, hmacKey: 'test-key' });
    assert.equal(first.record({ type: 'decision', sessionId: 's1' }), 1);
    assert.equal(first.record({ type: 'approval', sessionId: 's1' }), 2);
    first.close();
    assert.equal(new AuditLog({ path, hmacKey: 'test-key' }).verify().ok, true);
    const resumed = new AuditLog({ path, hmacKey: 'test-key' });
    assert.equal(resumed.record({ type: 'heartbeat', sessionId: 's1' }), 3);
    resumed.close();
    assert.equal(readFileSync(`${path}.head.json`, 'utf8').includes('"seq":3'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：内容篡改与错误 HMAC 均 fail-closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-tamper-'));
  try {
    const path = join(root, 'audit.log');
    const log = new AuditLog({ path, hmacKey: 'test-key' });
    log.record({ type: 'decision', sessionId: 's1', actor: 'owner' });
    log.close();
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    first.actor = 'attacker';
    writeFileSync(path, `${JSON.stringify(first)}\n`);
    assert.equal(new AuditLog({ path, hmacKey: 'test-key' }).verify().ok, false);
    assert.equal(new AuditLog({ path, hmacKey: 'wrong-key' }).verify().ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：无目标、空链、旧格式、窗口截断与关闭后写入', () => {
  const inMemory = new AuditLog();
  assert.equal(inMemory.record({ type: 'noop' }), undefined);
  inMemory.close();

  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-branches-'));
  try {
    const emptyPath = join(root, 'empty.log');
    assert.deepEqual(new AuditLog({ path: emptyPath }).verify(), { ok: true, count: 0 });

    const legacyPath = join(root, 'legacy.log');
    writeFileSync(legacyPath, JSON.stringify({ type: 'legacy', actor: 'old' }) + '\n');
    assert.equal(new AuditLog({ path: legacyPath }).verify().ok, null);

    const windowPath = join(root, 'window.log');
    const windowLog = new AuditLog({ path: windowPath, maxReadBytes: 500 });
    windowLog.record({ type: 'one', detail: 'x'.repeat(200) });
    windowLog.record({ type: 'two', detail: 'y'.repeat(200) });
    windowLog.record({ type: 'three', detail: 'z'.repeat(200) });
    windowLog.close();
    assert.ok(statSync(windowPath).size > 500);
    const windowed = new AuditLog({ path: windowPath, maxReadBytes: 500 });
    const report = windowed.verify();
    assert.equal(report.truncated, true, JSON.stringify(report));
    assert.equal(typeof report.firstSeq, 'number');

    const closedPath = join(root, 'closed.log');
    const closed = new AuditLog({ path: closedPath });
    closed.close();
    assert.equal(closed.record({ type: 'after-close' }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：缺字段、seq 错位、prev 断裂与 sidecar 失效均 fail-closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-cases-'));
  try {
    const path = join(root, 'audit.log');
    const log = new AuditLog({ path });
    log.record({ type: 'one' });
    log.record({ type: 'two' });
    log.close();
    const good = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

    const missing = { ...good[0] };
    delete missing['seq'];
    writeFileSync(path, [missing, good[1]].map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    const missingPrev = { ...good[0] };
    delete missingPrev['prev'];
    writeFileSync(path, [missingPrev, good[1]].map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    const missingHash = { ...good[0] };
    delete missingHash['hash'];
    writeFileSync(path, [missingHash, good[1]].map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    const badSeq = [{ ...good[0], seq: 2 }, good[1]];
    writeFileSync(path, badSeq.map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    const brokenPrev = [{ ...good[0] }, { ...good[1], prev: 'f'.repeat(64) }];
    writeFileSync(path, brokenPrev.map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    writeFileSync(path, good.map((line) => JSON.stringify(line)).join('\n') + '\n');
    writeFileSync(`${path}.head.json`, JSON.stringify({ seq: 99, prev: 'f'.repeat(64), size: -1 }));
    const resumed = new AuditLog({ path });
    assert.equal(resumed.record({ type: 'three' }), 3);
    resumed.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：截断旧格式、坏行、缺失目标与 sidecar 写失败分支', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-more-'));
  try {
    const legacyPath = join(root, 'legacy-window.log');
    writeFileSync(
      legacyPath,
      JSON.stringify({ type: 'legacy-one', detail: 'x'.repeat(200) }) + '\n'
        + JSON.stringify({ type: 'legacy-two', detail: 'y'.repeat(200) }) + '\n',
    );
    const legacy = new AuditLog({ path: legacyPath, maxReadBytes: 250 }).verify();
    assert.equal(legacy.ok, null);
    assert.equal(legacy.truncated, true);

    const mixedPath = join(root, 'mixed.log');
    writeFileSync(
      mixedPath,
      'not-json\n'
        + JSON.stringify({ type: 'no-chain' }) + '\n'
        + JSON.stringify({ type: 'two', seq: 2, prev: 'x', hash: 'y' }) + '\n',
    );
    assert.equal(new AuditLog({ path: mixedPath }).verify().ok, false);

    const missingPath = join(root, 'missing.log');
    const missing = new AuditLog({ path: missingPath });
    rmSync(missingPath);
    assert.deepEqual(missing.verify(), { ok: true, count: 0 });
    missing.close();

    const truncatedMissingPath = join(root, 'truncated-missing.log');
    writeFileSync(
      truncatedMissingPath,
      JSON.stringify({
        type: 'one',
        seq: 1,
        prev: '0'.repeat(64),
        hash: 'a'.repeat(64),
        detail: 'x'.repeat(300),
      }) + '\n'
        + JSON.stringify({ type: 'no-seq', prev: 'x', hash: 'y' }) + '\n'
        + JSON.stringify({ type: 'two', seq: 2, prev: 'x', hash: 'y' }) + '\n',
    );
    const truncatedMissing = new AuditLog({ path: truncatedMissingPath, maxReadBytes: 120 }).verify();
    assert.equal(truncatedMissing.ok, false);

    const truncatedPrevPath = join(root, 'truncated-prev.log');
    writeFileSync(
      truncatedPrevPath,
      JSON.stringify({ type: 'one', detail: 'x'.repeat(300) }) + '\n'
        + JSON.stringify({ type: 'no-prev', seq: 1, hash: 'y' }) + '\n'
        + JSON.stringify({ type: 'two', seq: 2, prev: 'x', hash: 'y' }) + '\n',
    );
    assert.equal(
      new AuditLog({ path: truncatedPrevPath, maxReadBytes: 120 }).verify().ok,
      false,
    );

    const blockedHeadPath = join(root, 'blocked-head.log');
    mkdirSync(`${blockedHeadPath}.head.json`);
    const blocked = new AuditLog({ path: blockedHeadPath });
    blocked.record({ type: 'one' });
    blocked.close();

    const sidecarPath = join(root, 'sidecar.log');
    const sidecar = new AuditLog({ path: sidecarPath });
    sidecar.record({ type: 'one' });
    sidecar.close();
    const resumed = new AuditLog({ path: sidecarPath });
    assert.equal(resumed.record({ type: 'two' }), 2);
    resumed.close();

    const directoryLog = new AuditLog({ dir: root });
    assert.equal(directoryLog.record({ type: 'directory', ts: '2026-12-14T00:00:00.000Z' }), 1);
    assert.equal(directoryLog.verify().ok, true);
    directoryLog.close();
    assert.match(readFileSync(join(root, 'audit.log'), 'utf8'), /"type":"directory"/u);

    const noNewlinePath = join(root, 'no-newline.log');
    writeFileSync(noNewlinePath, 'x'.repeat(500));
    assert.deepEqual(
      new AuditLog({ path: noNewlinePath, maxReadBytes: 50 }).verify(),
      { ok: true, count: 0 },
    );

    const malformedHeadPath = join(root, 'malformed-head.log');
    const malformedHead = new AuditLog({ path: malformedHeadPath });
    malformedHead.record({ type: 'one' });
    malformedHead.close();
    writeFileSync(`${malformedHeadPath}.head.json`, '{broken');
    const malformedResume = new AuditLog({ path: malformedHeadPath });
    assert.equal(malformedResume.record({ type: 'two' }), 2);
    malformedResume.close();

    const failedWritePath = join(root, 'failed-write.log');
    const failedWrite = new AuditLog({ path: failedWritePath });
    const descriptor = (failedWrite as unknown as { fd: number | undefined }).fd;
    assert.equal(typeof descriptor, 'number');
    closeSync(descriptor!);
    assert.equal(failedWrite.record({ type: 'cannot-write' }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
