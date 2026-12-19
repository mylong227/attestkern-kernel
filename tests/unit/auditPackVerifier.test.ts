/**
 * AuditPackVerifier 的端口注入契约：I/O 失败负例 + 实例隔离。
 *
 * 钉住阶段2步骤3的判据：verifyFile 的 fs 边界经 ArtifactReader 注入，
 * 测试用 fake 覆盖缺文件/读错/隔离场景，不依赖任何静态覆写或 reset。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ArtifactReader } from '../../src/contracts/ports/receipts/artifactReader.ts';
import { AuditPackVerifier } from '../../src/kernel/receipts/auditPack/auditPackVerifier.ts';

/** 记录调用序列的 fake reader（ verifies 端口被真实调用，而非只做空壳）。 */
class RecordingReader implements ArtifactReader {
  public readonly calls: string[] = [];
  public constructor(
    private readonly existsValue: boolean,
    private readonly lines: readonly string[],
    private readonly throwOnRead: boolean = false,
  ) {}

  public exists(path: string): boolean {
    this.calls.push(`exists:${path}`);
    return this.existsValue;
  }

  public forEachLine(path: string, onLine: (line: string) => void): void {
    this.calls.push(`forEachLine:${path}`);
    if (this.throwOnRead) throw new Error('disk read error');
    for (const line of this.lines) onLine(line);
  }
}

test('verifyFile：缺文件走 EMPTY_PACK，不触达逐行读取', () => {
  const reader = new RecordingReader(false, []);
  const verdict = new AuditPackVerifier(reader).verifyFile('/no/such/file.jsonl', 'issuer');
  assert.equal(verdict.ok, false);
  assert.equal(verdict.receiptCount, 0);
  assert.deepEqual(
    reader.calls,
    ['exists:/no/such/file.jsonl'],
    '缺文件短路：只判存在性，不逐行读',
  );
  assert.ok(verdict.problems.some((problem) => problem.code === 'EMPTY_PACK'));
});

test('verifyFile：读错误被转 MALFORMED_PACK（fail-closed，不抛裸异常）', () => {
  const reader = new RecordingReader(true, [], true);
  const verdict = new AuditPackVerifier(reader).verifyFile('/some/file.jsonl', 'issuer');
  assert.equal(verdict.ok, false);
  assert.deepEqual(reader.calls, ['exists:/some/file.jsonl', 'forEachLine:/some/file.jsonl']);
  assert.ok(
    verdict.problems.some(
      (problem) => problem.code === 'MALFORMED_PACK' && problem.detail.includes('disk read error'),
    ),
    '读错误如实入问题码，不静默放行',
  );
});

test('verifyFile：空行与撕裂墓碑跳过，计数只算业务回执', () => {
  const reader = new RecordingReader(true, [
    '',
    JSON.stringify({ kind: 'torn', at: 'x', bytes: 7 }),
    '   ',
  ]);
  const verdict = new AuditPackVerifier(reader).verifyFile('/some/file.jsonl', 'issuer');
  assert.equal(verdict.receiptCount, 0);
  assert.ok(verdict.problems.some((problem) => problem.code === 'EMPTY_PACK'));
});

test('verifyFile：两实例各自持有 reader，互不共享状态', () => {
  const a = new RecordingReader(false, []);
  const b = new RecordingReader(true, ['not-json']);
  const verifierA = new AuditPackVerifier(a);
  const verifierB = new AuditPackVerifier(b);
  const verdictA = verifierA.verifyFile('/a.jsonl', 'issuer');
  const verdictB = verifierB.verifyFile('/b.jsonl', 'issuer');
  assert.equal(verdictA.receiptCount, 0);
  assert.equal(verdictB.ok, false);
  assert.ok(verdictB.problems.some((problem) => problem.code === 'MALFORMED_PACK'));
  assert.deepEqual(a.calls, ['exists:/a.jsonl']);
  assert.deepEqual(b.calls, ['exists:/b.jsonl', 'forEachLine:/b.jsonl']);
});

test('verify：验证工作流同样由实例承载，纯计算不触达 reader', () => {
  const reader = new RecordingReader(false, []);
  const verifier = new AuditPackVerifier(reader);
  const verdict = verifier.verify({ receipts: [], issuerId: 'issuer', exportedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'EMPTY_PACK'));
  assert.deepEqual(reader.calls, [], 'verify 为纯计算，绝不读取工件');
});
