import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { AuditLog } from '../../src/kernel/receipts/auditLog.ts';
import { AuditSegmentManifestStore } from '../../src/kernel/receipts/auditLog/auditSegmentManifestStore.ts';
import { HashChain } from '../../src/kernel/receipts/hashChain.ts';
import { DurableJsonlAppender } from '../../src/kernel/util/api/jsonl.ts';
import { AuditWindowReader } from '../../src/kernel/receipts/auditLog/auditWindowReader.ts';
import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';

test('审计日志时间字段丢失时分段核验、轮转复读及重启续写均拒绝原签名', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-missing-ts-'));
  try {
    const path = join(root, 'audit.log');
    writeFileSync(path, '');
    const log = new AuditLog({ path, rotation: true, maxReadBytes: 1 });
    assert.equal(log.record({ type: 'entry', ts: '2026-12-30' }), 1);
    const line = JSON.parse(readFileSync(path, 'utf8'));
    const damaged = JSON.stringify({ ...line, ts: undefined }) + '\n';
    writeFileSync(path, damaged);
    const head = path + '.head.json';
    writeFileSync(head, JSON.stringify({ seq: line.seq, prev: line.hash, size: Buffer.byteLength(damaged) }));
    const verdict = log.verify();
    assert.equal(verdict.ok, false);
    assert.equal(verdict.brokenAt, 1);
    assert.equal(log.record({ type: 'rotate' }), undefined);
    rmSync(head);
    assert.equal(log.record({ type: 'restore' }), undefined);
    assert.equal(existsSync(head), false);
    assert.equal(readFileSync(path, 'utf8'), damaged);
    log.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('末项缺失序号时使用有效链头定位断裂，不能当作可续写的旧记录', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-missing-seq-'));
  try {
    const path = join(root, 'audit.log');
    const log = new AuditLog({ path });
    assert.equal(log.record({ type: 'entry' }), 1);
    const valid = readFileSync(path, 'utf8');
    const damaged = valid.replace('"seq":1', '"mis":1');
    assert.notEqual(damaged, valid);
    writeFileSync(path, damaged);
    const report = log.verify();
    assert.equal(report.ok, false);
    assert.equal(report.brokenAt, 1);
    assert.match(String(report.reason), /sidecar/u);
    log.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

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

test('AuditLog：陈旧实例后关闭不覆盖在写者的链头', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-close-'));
  try {
    const path = join(root, 'audit.log');
    const first = new AuditLog({ path });
    const second = new AuditLog({ path });
    assert.equal(first.record({ type: 'first' }), 1);
    assert.equal(second.record({ type: 'second' }), 2);
    second.close();
    first.close(); // 陈旧实例后关：必须在锁内重读到 seq=2
    const head = JSON.parse(readFileSync(`${path}.head.json`, 'utf8')) as { readonly seq: number };
    assert.equal(head.seq, 2);
    assert.equal(new AuditLog({ path }).verify().ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：close 遇锁冲突降级告警，不覆盖他者链头', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-close-conflict-'));
  try {
    const path = join(root, 'audit.log');
    const writer = new AuditLog({ path });
    assert.equal(writer.record({ type: 'first' }), 1);
    const stale = new AuditLog({ path });
    const lock = new FileLock(path, { waitMs: 50, leaseMs: 10_000 });
    let inside = false;
    lock.withLock(() => {
      stale.close(); // 他人持锁：withLock 抢不到，走 close_conflict 降级
      inside = true;
    });
    assert.equal(inside, true);
    assert.equal(new AuditLog({ path }).verify().ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：多实例写者在锁内重读链尾，不产生同 seq 分叉', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-lock-'));
  try {
    const path = join(root, 'audit.log');
    const first = new AuditLog({ path });
    const second = new AuditLog({ path });
    assert.equal(first.record({ type: 'first' }), 1);
    assert.equal(second.record({ type: 'second' }), 2);
    first.close();
    second.close();
    const seqs = readFileSync(path, 'utf8').trim().split('\n').map((line) =>
      (JSON.parse(line) as { readonly seq: number }).seq);
    assert.deepEqual(seqs, [1, 2]);
    assert.equal(new AuditLog({ path }).verify().ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：构造期恢复必须取得文件锁，不能与活动写者竞态', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-constructor-lock-'));
  try {
    const path = join(root, 'audit.log');
    const lock = new FileLock(path, { waitMs: 0, leaseMs: 10_000 });
    assert.equal(lock.tryAcquire(), true);
    try {
      assert.throws(
        () => new AuditLog({ path }),
        (error: unknown) => error instanceof AttestError && error.code === ErrorCode.CONFLICT,
      );
    } finally {
      lock.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：未配置目标、目标消失与运行期同步状态均显式 fail-closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-internal-'));
  try {
    const path = join(root, 'audit.log');
    const log = new AuditLog({ path });
    log.record({ type: 'one' });
    assert.equal(log.verify().ok, true);
    const head = readFileSync(`${path}.head.json`, 'utf8');
    const intact = new DurableJsonlAppender(path).repairSync();
    const append = vi.spyOn(DurableJsonlAppender.prototype, 'appendSync').mockImplementationOnce(() => {
      rmSync(path);
      return intact;
    });
    try {
      assert.equal(log.record({ type: 'lost-target' }), undefined);
      assert.equal(readFileSync(`${path}.head.json`, 'utf8'), head);
    } finally {
      append.mockRestore();
    }
    rmSync(`${path}.head.json`);
    assert.deepEqual(log.verify(), { ok: true, count: 0 });
    assert.equal(log.record({ type: 'restart' }), 1);
    log.close();

    const partialPath = join(root, 'partial.log');
    writeFileSync(partialPath, `${JSON.stringify({ type: 'partial', seq: 1 })}\n`);
    const partial = new AuditLog({ path: partialPath });
    const before = readFileSync(partialPath, 'utf8');
    assert.equal(partial.record({ type: 'append-partial' }), undefined);
    assert.equal(readFileSync(partialPath, 'utf8'), before);
    assert.equal(existsSync(`${partialPath}.head.json`), false);
    partial.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：锁冲突、空白行与截断缺少 sidecar 均不写入', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-branches-extra-'));
  try {
    const path = join(root, 'locked.log');
    const locked = new AuditLog({ path });
    const lock = vi.spyOn(FileLock.prototype, 'withLock').mockReturnValue(false);
    try {
      assert.equal(locked.record({ type: 'locked' }), undefined);
    } finally {
      lock.mockRestore();
    }

    const blankPath = join(root, 'blank.log');
    const blank = new AuditLog({ path: blankPath });
    writeFileSync(blankPath, '\n \n');
    assert.deepEqual(blank.read(), []);

    const truncatedPath = join(root, 'truncated.log');
    const writer = new AuditLog({ path: truncatedPath, maxReadBytes: 128 });
    writer.record({ type: 'one', detail: 'x'.repeat(300) });
    writer.close();
    rmSync(`${truncatedPath}.head.json`);
    const truncated = new AuditLog({ path: truncatedPath, maxReadBytes: 128 });
    assert.equal(truncated.record({ type: 'append' }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：内容篡改、错误 HMAC 与尾部删除均 fail-closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-tamper-'));
  try {
    const path = join(root, 'audit.log');
    const log = new AuditLog({ path, hmacKey: 'test-key' });
    log.record({ type: 'decision', sessionId: 's1', actor: 'owner' });
    log.record({ type: 'approval', sessionId: 's1', actor: 'owner' });
    log.close();
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    first.actor = 'evilx';
    writeFileSync(path, [JSON.stringify(first), lines[1]].join('\n') + '\n');
    assert.equal(new AuditLog({ path, hmacKey: 'test-key' }).verify().ok, false);
    assert.equal(new AuditLog({ path, hmacKey: 'wrong-key' }).verify().ok, false);
    writeFileSync(path, `${lines[0]}\n`);
    assert.equal(new AuditLog({ path, hmacKey: 'test-key' }).verify().ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：无目标、空链、旧格式、关闭后写入与目录目标', () => {
  const inMemory = new AuditLog();
  assert.equal(inMemory.record({ type: 'noop' }), undefined);
  assert.deepEqual(inMemory.read(), []);
  assert.deepEqual(inMemory.verify(), { ok: true, count: 0 });
  inMemory.close();

  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-branches-'));
  try {
    const emptyPath = join(root, 'empty.log');
    assert.deepEqual(new AuditLog({ path: emptyPath }).verify(), { ok: true, count: 0 });

    const legacyPath = join(root, 'legacy.log');
    writeFileSync(legacyPath, JSON.stringify({ type: 'legacy', actor: 'old' }) + '\n');
    assert.equal(new AuditLog({ path: legacyPath }).verify().ok, null);

    const closedPath = join(root, 'closed.log');
    const closed = new AuditLog({ path: closedPath });
    closed.close();
    closed.close();
    assert.equal(closed.record({ type: 'after-close' }), undefined);

    const directoryLog = new AuditLog({ dir: root });
    assert.equal(directoryLog.record({ type: 'directory', ts: '2026-12-14T00:00:00.000Z' }), 1);
    assert.equal(directoryLog.verify().ok, true);
    directoryLog.close();
    assert.match(readFileSync(join(root, 'audit.log'), 'utf8'), /"type":"directory"/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：链字段缺失、seq 错位、prev 断裂、sidecar 缺失与损坏均不冒充健康', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-cases-'));
  try {
    const path = join(root, 'audit.log');
    const log = new AuditLog({ path });
    log.record({ type: 'one' });
    log.record({ type: 'two' });
    log.close();
    const good = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

    const missing = { ...good[0] };
    delete missing['hash'];
    writeFileSync(path, [missing, good[1]].map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    const badSeq = [{ ...good[0], seq: 2 }, good[1]];
    writeFileSync(path, badSeq.map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    const brokenPath = join(root, 'broken-chain.log');
    writeFileSync(brokenPath, badSeq.map((line) => JSON.stringify(line)).join('\n') + '\n');
    const broken = new AuditLog({ path: brokenPath });
    assert.equal(broken.record({ type: 'append-broken' }), undefined);

    const brokenPrev = [{ ...good[0] }, { ...good[1], prev: 'f'.repeat(64) }];
    writeFileSync(path, brokenPrev.map((line) => JSON.stringify(line)).join('\n') + '\n');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    writeFileSync(path, good.map((line) => JSON.stringify(line)).join('\n') + '\n');
    rmSync(`${path}.head.json`);
    assert.equal(new AuditLog({ path }).verify().ok, null);

    writeFileSync(`${path}.head.json`, '{broken');
    assert.equal(new AuditLog({ path }).verify().ok, false);

    const incompletePath = join(root, 'incomplete.log');
    writeFileSync(
      incompletePath,
      `${JSON.stringify({ type: 'one', seq: 1 })}\n`,
    );
    assert.equal(new AuditLog({ path: incompletePath }).verify().ok, false);

    const wrongSeqPath = join(root, 'wrong-seq.log');
    const wrongSeq = new AuditLog({ path: wrongSeqPath });
    wrongSeq.record({ type: 'one' });
    wrongSeq.close();
    const wrongSeqHead = JSON.parse(readFileSync(`${wrongSeqPath}.head.json`, 'utf8')) as Record<string, unknown>;
    writeFileSync(`${wrongSeqPath}.head.json`, JSON.stringify({ ...wrongSeqHead, seq: 0 }));
    assert.equal(new AuditLog({ path: wrongSeqPath }).verify().ok, false);

    const wrongPrevPath = join(root, 'wrong-prev.log');
    const wrongPrev = new AuditLog({ path: wrongPrevPath });
    wrongPrev.record({ type: 'one' });
    wrongPrev.close();
    const wrongPrevHead = JSON.parse(readFileSync(`${wrongPrevPath}.head.json`, 'utf8')) as Record<string, unknown>;
    writeFileSync(`${wrongPrevPath}.head.json`, JSON.stringify({ ...wrongPrevHead, prev: 'f'.repeat(64) }));
    assert.equal(new AuditLog({ path: wrongPrevPath }).verify().ok, false);

    const missingTargetPath = join(root, 'missing-target.log');
    const missingTarget = new AuditLog({ path: missingTargetPath });
    missingTarget.record({ type: 'one' });
    missingTarget.close();
    rmSync(missingTargetPath);
    assert.equal(missingTarget.record({ type: 'append-missing' }), undefined);
    assert.equal(new AuditLog({ path: missingTargetPath }).verify().ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：撕裂尾行自愈、垃圾/null 拒绝与运行期损坏 fail-closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-corrupt-'));
  try {
    const tornPath = join(root, 'torn.log');
    const first = new AuditLog({ path: tornPath });
    first.record({ type: 'one' });
    first.close();
    writeFileSync(tornPath, readFileSync(tornPath, 'utf8') + '{"type":"torn"');
    const resumed = new AuditLog({ path: tornPath });
    assert.equal(resumed.record({ type: 'two' }), 2);
    assert.equal(resumed.verify().ok, true);
    assert.equal(readFileSync(tornPath, 'utf8').includes('"kind":"torn"'), true);

    const circularPath = join(root, 'circular.log');
    const circularLog = new AuditLog({ path: circularPath });
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    assert.equal(circularLog.record({ type: 'circular', detail: circular }), undefined);

    const tombstonePath = join(root, 'tombstone.log');
    writeFileSync(tombstonePath, '{"kind":"torn","at":"2026-12-14T00:00:00Z","bytes":1}\n');
    assert.equal(new AuditLog({ path: tombstonePath }).verify().ok, null);

    for (const [name, content] of [
      ['garbage.log', 'not-json\n'],
      ['null.log', 'null\n'],
    ] as const) {
      const path = join(root, name);
      writeFileSync(path, content);
      assert.throws(
        () => new AuditLog({ path }),
        (error: unknown) => error instanceof AttestError && error.code === ErrorCode.STORAGE_CORRUPT,
      );
    }
    const repairedPath = join(root, 'repaired.log');
    writeFileSync(repairedPath, '{"type":"x"}');
    assert.equal(new AuditLog({ path: repairedPath }).verify().ok, null);

    const runtimePath = join(root, 'runtime.log');
    const runtime = new AuditLog({ path: runtimePath });
    writeFileSync(runtimePath, 'not-json\n');
    assert.equal(runtime.record({ type: 'append-corrupt' }), undefined);
    assert.equal(runtime.verify().ok, false);
    assert.throws(
      () => runtime.read(),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.STORAGE_CORRUPT,
    );

    const unterminatedPath = join(root, 'runtime-unterminated.log');
    const unterminated = new AuditLog({ path: unterminatedPath });
    writeFileSync(unterminatedPath, '{"type":"x"}');
    assert.equal(unterminated.verify().ok, false);
    assert.equal(unterminated.record({ type: 'append-unterminated' }), undefined);
    assert.equal(unterminated.verify().ok, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：窗口截断、读写失败与 sidecar 写入失败分支', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-more-'));
  try {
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
    assert.equal(report.ok, null);
    assert.equal(typeof report.firstSeq, 'number');
    rmSync(`${windowPath}.head.json`);
    assert.equal(windowed.verify().ok, null);
    const recovered = new AuditLog({ path: windowPath, maxReadBytes: 500 });
    const tail = readFileSync(windowPath, 'utf8').replace('"two"', '"TWO"');
    writeFileSync(windowPath, tail);
    const altered = recovered.verify();
    assert.equal(altered.ok, false);
    assert.equal(altered.truncated, true);
    assert.equal(recovered.record({ type: 'cannot-append' }), undefined);
    assert.equal(readFileSync(windowPath, 'utf8'), tail);

    const prefixPath = join(root, 'prefix.log');
    const prefixWriter = new AuditLog({ path: prefixPath });
    prefixWriter.record({ type: 'one', detail: 'a'.repeat(250) });
    prefixWriter.record({ type: 'two', detail: 'b'.repeat(250) });
    prefixWriter.record({ type: 'three', detail: 'c'.repeat(250) });
    prefixWriter.close();
    const prefixLines = readFileSync(prefixPath, 'utf8').trimEnd().split('\n');
    prefixLines[0] = prefixLines[0]!.replace('"one"', '"ONE"');
    writeFileSync(prefixPath, `${prefixLines.join('\n')}\n`);
    const prefixReport = new AuditLog({ path: prefixPath, maxReadBytes: 800 }).verify();
    assert.equal(prefixReport.ok, null);
    assert.equal(prefixReport.truncated, true);

    const oversizedPath = join(root, 'oversized-tail.log');
    const oversized = new AuditLog({ path: oversizedPath, maxReadBytes: 64 });
    oversized.record({ type: 'large', detail: 'x'.repeat(500) });
    oversized.close();
    assert.deepEqual(new AuditLog({ path: oversizedPath, maxReadBytes: 64 }).verify().ok, null);
    assert.equal(
      new AuditLog({ path: oversizedPath, maxReadBytes: 64 }).record({ type: 'append' }),
      undefined,
    );

    const malformedTruncatedPath = join(root, 'malformed-truncated.log');
    const malformedTruncated = new AuditLog({ path: malformedTruncatedPath, maxReadBytes: 20 });
    writeFileSync(malformedTruncatedPath, `${'x'.repeat(50)}\nnot-json\n`);
    assert.equal(malformedTruncated.verify().truncated, true);
    assert.equal(malformedTruncated.verify().ok, false);

    const tombstonePath = join(root, 'tombstone-window.log');
    const tombstoneLog = new AuditLog({ path: tombstonePath, maxReadBytes: 80 });
    writeFileSync(
      tombstonePath,
      `${'x'.repeat(100)}\n${JSON.stringify({ kind: 'torn', at: '2026-12-14T00:00:00Z', bytes: 1 })}\n`,
    );
    assert.equal(tombstoneLog.verify().ok, null);

    const emptyWindowPath = join(root, 'empty-window.log');
    const emptyWindow = new AuditLog({ path: emptyWindowPath, maxReadBytes: 3 });
    writeFileSync(emptyWindowPath, `${'x'.repeat(50)}\n\n`);
    assert.equal(emptyWindow.verify().ok, null);

    const legacyWindowPath = join(root, 'legacy-window.log');
    const legacyWindow = new AuditLog({ path: legacyWindowPath, maxReadBytes: 100 });
    writeFileSync(
      legacyWindowPath,
      Array.from({ length: 5 }, () => JSON.stringify({ type: 'legacy', detail: 'x'.repeat(20) })).join('\n') + '\n',
    );
    assert.equal(legacyWindow.verify().truncated, true);
    assert.equal(legacyWindow.verify().ok, null);

    const incompleteWindowPath = join(root, 'incomplete-window.log');
    const incompleteWindow = new AuditLog({ path: incompleteWindowPath, maxReadBytes: 100 });
    writeFileSync(
      incompleteWindowPath,
      Array.from({ length: 5 }, (_, index) => JSON.stringify({ type: 'partial', seq: index + 1 })).join('\n') + '\n',
    );
    assert.equal(incompleteWindow.verify().truncated, true);
    assert.equal(incompleteWindow.verify().ok, false);

    const emptyHeadPath = join(root, 'empty-head.log');
    const emptyHead = new AuditLog({ path: emptyHeadPath });
    writeFileSync(`${emptyHeadPath}.head.json`, JSON.stringify({ seq: 1, prev: '0'.repeat(64), size: 0 }));
    assert.equal(emptyHead.verify().ok, false);

    const invalidHeadPath = join(root, 'invalid-head.log');
    const invalidHead = new AuditLog({ path: invalidHeadPath });
    writeFileSync(`${invalidHeadPath}.head.json`, JSON.stringify({ seq: 'x', prev: 'z', size: 0 }));
    assert.equal(invalidHead.verify().ok, false);

    const invalidPrevPath = join(root, 'invalid-prev.log');
    const invalidPrev = new AuditLog({ path: invalidPrevPath });
    writeFileSync(`${invalidPrevPath}.head.json`, JSON.stringify({ seq: 0, prev: 'z', size: 0 }));
    assert.equal(invalidPrev.verify().ok, false);

    const nullHeadPath = join(root, 'null-head.log');
    const nullHead = new AuditLog({ path: nullHeadPath });
    writeFileSync(`${nullHeadPath}.head.json`, 'null\n');
    assert.equal(nullHead.verify().ok, false);

    const noTimestampPath = join(root, 'no-timestamp.log');
    const canonical = JSON.stringify({
      ts: '',
      type: 'legacy-hash',
      sessionId: undefined,
      actor: undefined,
      detail: undefined,
      seq: 1,
    });
    const hash = HashChain.hash(HashChain.GENESIS, canonical, '\u0000');
    const noTimestampLine = JSON.stringify({
      type: 'legacy-hash',
      seq: 1,
      prev: HashChain.GENESIS,
      hash,
    });
    writeFileSync(noTimestampPath, `${noTimestampLine}\n`);
    writeFileSync(
      `${noTimestampPath}.head.json`,
      JSON.stringify({ seq: 1, prev: hash, size: statSync(noTimestampPath).size }),
    );
    const noTimestamp = new AuditLog({ path: noTimestampPath });
    assert.equal(noTimestamp.verify().ok, true);

    const blockedHeadPath = join(root, 'blocked-head.log');
    mkdirSync(`${blockedHeadPath}.head.json`);
    const blocked = new AuditLog({ path: blockedHeadPath });
    assert.equal(blocked.record({ type: 'one' }), undefined);
    assert.equal(statSync(blockedHeadPath).size, 0);
    assert.equal(blocked.verify().ok, false);
    blocked.close();

    const failedWritePath = join(root, 'failed-write.log');
    const failedWrite = new AuditLog({ path: failedWritePath });
    writeFileSync(failedWritePath, '');
    rmSync(failedWritePath);
    mkdirSync(failedWritePath);
    assert.equal(failedWrite.record({ type: 'cannot-write' }), undefined);

    const missingPath = join(root, 'missing.log');
    const missing = new AuditLog({ path: missingPath });
    assert.deepEqual(missing.verify(), { ok: true, count: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('审计轮转前再次校验活动段，损坏或缺行时保留原件', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-rotate-corrupt-'));
  try {
    const path = join(root, 'activity.log');
    const log = new AuditLog({ path, rotation: true, maxReadBytes: 1 });
    log.record({ type: 'original' });
    const valid = readFileSync(path, 'utf8');
    const reader = new AuditWindowReader(path, Buffer.byteLength(valid), fs);
    for (const bytes of ['\n', '{\n', valid.trimEnd(), '{"type":"partial"}\n', valid.replace('original', 'modified')]) {
      writeFileSync(path, valid);
      // 第一次同步命中链头，轮转复读时活动段已被另一写者改动。
      const read = vi.spyOn(AuditWindowReader.prototype, 'readWindow').mockImplementationOnce(() => {
        writeFileSync(path, bytes);
        return reader.readWindow(Buffer.byteLength(valid));
      });
      try {
        assert.equal(log.record({ type: 'rotate' }), undefined);
        assert.equal(readFileSync(path, 'utf8'), bytes);
      } finally {
        read.mockRestore();
      }
    }
    writeFileSync(path, valid);
    assert.equal(new AuditLog({ path, rotation: true }).verify().ok, true);
    log.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：分段轮转后跨段全链可验证且不再停写', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-rotation-'));
  try {
    const path = join(root, 'rotating.log');
    const log = new AuditLog({ path, hmacKey: 'test-key', maxReadBytes: 512, rotation: true });
    const total = 40;
    for (let i = 0; i < total; i += 1) {
      assert.equal(log.record({ type: 'step', detail: `payload-${String(i)}-${'x'.repeat(80)}` }), i + 1);
    }
    log.close();

    const store = new AuditSegmentManifestStore(path, false);
    const manifest = store.read();
    assert.ok(manifest.segments.length > 1, JSON.stringify(manifest.segments.length));
    assert.ok(existsSync(store.segmentPath(1)));

    const reader = new AuditLog({ path, hmacKey: 'test-key', maxReadBytes: 512, rotation: true });
    const report = reader.verify();
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.count, total);
    assert.equal(reader.read().length, total);
    assert.equal(reader.record({ type: 'after-restart' }), total + 1);
    reader.close();
    assert.equal(new AuditLog({ path, hmacKey: 'test-key', rotation: true }).verify().ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：分段轮转中断恢复与旧段损坏可定位', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-rotation-crash-'));
  try {
    const path = join(root, 'crash.log');
    const log = new AuditLog({ path, maxReadBytes: 512, rotation: true });
    for (let i = 0; i < 6; i += 1) {
      assert.ok(log.record({ type: 'step', detail: `p-${i}-${'x'.repeat(80)}` }) !== undefined);
    }
    log.close();

    const store = new AuditSegmentManifestStore(path, false);
    const firstSegment = store.segmentPath(1);
    // 模拟 rename 完成但活动文件未建立：删除当前活动文件，构造时应按清单补建空活动文件。
    // 模拟活动文件在封存后尚未建立的崩溃窗口：清单末段 seq 已知，活动文件中的未封存事件丢失。
    rmSync(path);
    const recovered = new AuditLog({ path, maxReadBytes: 512, rotation: true });
    const surviving = recovered.verify();
    assert.equal(surviving.ok, true, JSON.stringify(surviving));
    // 链从清单末段续接（此处为 seq 4），不虚构已丢失的活动事件。
    assert.equal(recovered.record({ type: 'after-crash' }), (surviving.count ?? 0) + 1);
    recovered.close();
    assert.equal(new AuditLog({ path, maxReadBytes: 512, rotation: true }).verify().ok, true);

    // 旧段内容被替换：verify 必须变红并指出损坏位置。
    const lines = readFileSync(firstSegment, 'utf8').trimEnd().split('\n');
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    first['detail'] = 'tampered';
    writeFileSync(firstSegment, `${JSON.stringify(first)}\n${lines.slice(1).join('\n')}\n`);
    const broken = new AuditLog({ path, maxReadBytes: 512, rotation: true });
    const tamperReport = broken.verify();
    assert.equal(tamperReport.ok, false);
    assert.equal(tamperReport.brokenAt, 1);
    assert.match(String(tamperReport.reason), /篡改/u);
    // 与单文件语义一致：record 信任 head 侧车续写，完整链校验由 verify() 显式承担。
    // 篡改一旦被 verify 发现，复核方应据此拒收该审计包。
    assert.equal(broken.read().length, surviving.count + 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditSegmentManifestStore：坏 JSON / 形状 / 锚 / 序号 / 跨段链均 fail-closed，崩溃恢复补封存与活动文件', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-manifest-'));
  try {
    const path = join(root, 'manifest.log');
    const store = new AuditSegmentManifestStore(path, false);
    store.write({ version: 1, segments: [] });
    assert.deepEqual(store.read(), { version: 1, segments: [] });

    writeFileSync(store.path, '{', 'utf8');
    assert.throws(() => store.read(), /不可解析/u);
    writeFileSync(store.path, JSON.stringify({ version: 1, segments: [{ index: 1 }] }), 'utf8');
    assert.throws(() => store.read(), /字段非法/u);
    const base = {
      index: 1,
      file: store.segmentPath(1),
      firstSeq: 1,
      lastSeq: 1,
      firstPrev: HashChain.GENESIS,
      lastHash: 'a'.repeat(64),
      size: 10,
    };
    store.write({ version: 1, segments: [{ ...base, firstPrev: 'not-a-hash' }] });
    assert.throws(() => store.read(), /链锚非法/u);
    store.write({ version: 1, segments: [{ ...base, index: 2 }] });
    assert.throws(() => store.read(), /序号不连续/u);
    store.write({ version: 1, segments: [{ ...base, file: join(root, 'outside.log') }] });
    assert.throws(() => store.read(), /文件路径与序号不匹配/u);
    store.write({
      version: 1,
      segments: [base, {
        ...base, index: 2, file: store.segmentPath(2), firstSeq: 2, lastSeq: 2,
        firstPrev: 'b'.repeat(64), lastHash: 'c'.repeat(64),
      }],
    });
    assert.throws(() => store.read(), /跨段链断裂/u);

    store.write({ version: 1, segments: [base] });
    writeFileSync(path, '{"unsealed":true}\n', 'utf8');
    const heads: Array<{ readonly seq: number; readonly prev: string }> = [];
    assert.equal(store.recover((seq, prev) => { heads.push({ seq, prev }); }, () => undefined), true);
    assert.equal(existsSync(base.file), true);
    assert.equal(existsSync(path), true);
    assert.deepEqual(heads, [{ seq: 1, prev: 'a'.repeat(64) }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AuditLog：流式验证报告坏清单 / 缺段 / 坏行 / 边界不符 / 活动链头状态', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-audit-stream-verify-'));
  try {
    const path = join(root, 'stream.log');
    const writer = new AuditLog({ path, hmacKey: 'k', maxReadBytes: 256, rotation: true });
    for (let i = 0; i < 8; i += 1) writer.record({ type: 'step', detail: `event-${i}-${'x'.repeat(80)}` });
    writer.close();
    const reader = new AuditLog({ path, hmacKey: 'k', maxReadBytes: 256, rotation: true });
    const store = new AuditSegmentManifestStore(path, false);
    const segment = store.read().segments[0]!;
    const original = readFileSync(segment.file, 'utf8');

    const changed = original.replace('event-', 'other-');
    assert.notEqual(changed, original);
    writeFileSync(segment.file, changed);
    assert.equal(reader.verify().ok, false, '等长篡改也应被哈希链发现');
    writeFileSync(segment.file, `!${original.slice(1)}`, 'utf8');
    const malformed = reader.verify();
    assert.equal(malformed.ok, false);
    assert.match(String(malformed.reason), /不可解析/u);
    writeFileSync(segment.file, original, 'utf8');
    assert.equal(reader.verify().ok, true);

    const originalLines = original.trimEnd().split('\n');
    const withoutHash = JSON.parse(originalLines[0]!) as Record<string, unknown>;
    delete withoutHash['hash'];
    const firstLineBytes = Buffer.byteLength(originalLines[0]!, 'utf8');
    const padded = JSON.stringify(withoutHash).padEnd(firstLineBytes, ' ');
    writeFileSync(segment.file, `${[padded, ...originalLines.slice(1)].join('\n')}\n`, 'utf8');
    const incomplete = reader.verify();
    assert.equal(incomplete.ok, false);
    assert.match(String(incomplete.reason), /字段不全/u);
    writeFileSync(segment.file, original, 'utf8');

    const manifest = store.read();
    const lastIndex = manifest.segments.length - 1;
    store.write({
      version: 1,
      segments: manifest.segments.map((item, index) =>
        index === lastIndex ? { ...item, lastHash: '0'.repeat(64) } : item),
    });
    const boundary = reader.verify();
    assert.equal(boundary.ok, false);
    assert.match(String(boundary.reason), /边界不符/u);
    store.write({ version: 1, segments: manifest.segments });

    assert.notEqual(reader.record({ type: 'active' }), undefined);
    const headPath = `${path}.head.json`;
    const head = readFileSync(headPath, 'utf8');
    const active = readFileSync(path, 'utf8');
    writeFileSync(path, '{\n');
    assert.equal(reader.verify().ok, false);
    rmSync(path);
    assert.equal(reader.verify().ok, false);
    assert.equal(reader.read().length, 8);
    writeFileSync(headPath, JSON.stringify({ ...JSON.parse(head), size: 0 }));
    assert.match(reader.verify().reason ?? '', /链序号与分段清单/);
    writeFileSync(path, active);
    writeFileSync(headPath, '{', 'utf8');
    const invalidHead = reader.verify();
    assert.equal(invalidHead.ok, false);
    assert.match(String(invalidHead.reason), /sidecar/u);
    rmSync(headPath);
    assert.equal(reader.verify().ok, null);
    writeFileSync(headPath, head, 'utf8');

    const missing = store.read();
    rmSync(missing.segments[0]!.file);
    const missingReport = reader.verify();
    assert.throws(() => reader.read(), /不可解析/);
    assert.equal(missingReport.ok, false);
    assert.match(String(missingReport.reason), /分段缺失/u);

    writeFileSync(store.path, '{', 'utf8');
    const corrupt = reader.verify();
    assert.equal(corrupt.ok, false);
    assert.match(String(corrupt.reason), /不可解析/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
