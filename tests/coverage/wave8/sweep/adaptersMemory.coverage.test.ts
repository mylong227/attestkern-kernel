/**
 * wave8 / cov-ab 清扫 · 记忆与附件外置小件（临时目录 `attestkern-cov-ab-`）：
 *
 * - `TemporalTripleParser`：requires/prefers/owns 三个谓词族归一；
 * - `TemporalGraphScorer.tokensOf`：CJK 单字 + 双字 gram 与拉丁词；
 * - `FailureReflectionStore`：重复内容不重复写（读-判-写串行）；
 * - `SessionAttachmentSpiller.spillFiles`：小附件原样返回（只有大附件触发写盘）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { FailureReflectionStore } from '../../../../src/kernel/adapters/memory/failureReflectionStore.ts';
import { TemporalGraphScorer } from '../../../../src/kernel/adapters/memory/temporalGraphScorer.ts';
import { TemporalTripleParser } from '../../../../src/kernel/adapters/memory/temporalTripleParser.ts';
import { SessionAttachmentSpiller } from '../../../../src/kernel/adapters/storage/sessionAttachmentSpiller.ts';
import type { FileAttachment } from '../../../../src/contracts/ports/model/fileAttachment.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-ab-memory-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TemporalTripleParser：requires/prefers/owns 谓词归一', () => {
  const parser = new TemporalTripleParser();
  assert.equal(parser.extract('api requires database')?.predicate, 'require');
  assert.equal(parser.extract('team prefers tabs')?.predicate, 'prefer');
  assert.equal(parser.extract('alice owns repo')?.predicate, 'own');
  assert.equal(parser.extract('api uses cache')?.predicate, 'use');
  assert.equal(parser.extract('note: value')?.predicate, 'is');
  assert.equal(parser.extract('no operator here'), undefined);
});

test('TemporalGraphScorer.tokensOf：CJK 产出单字与双字 gram，拉丁词保留', () => {
  const tokens = new TemporalGraphScorer().tokensOf('检索 API');
  assert.ok(tokens.includes('检'));
  assert.ok(tokens.includes('检索'));
  assert.ok(tokens.includes('api'));
});

test('FailureReflectionStore：重复内容不重复写（第二次登录直接返回）', async () => {
  const dir = makeTempDir();
  const store = new FailureReflectionStore(dir);
  const input = {
    toolName: 'shell',
    targets: ['src/a.ts'],
    command: 'npm test',
    exitCode: 1,
    digest: 'assertion failed',
  };
  await store.remember(input);
  await store.remember(input);
  const recalled = await store.recall({ targets: ['src/a.ts'] });
  assert.equal(recalled.length, 1);
  assert.equal(recalled[0]?.toolName, 'shell');
});

test('SessionAttachmentSpiller.spillFiles：小附件原样返回，不触发写盘', async () => {
  const dir = makeTempDir();
  const spiller = new SessionAttachmentSpiller(dir);
  const small: FileAttachment = { name: 'a.txt', mediaType: 'text/plain', data: 'c21hbGw=' };
  const result = await spiller.spillFiles('s1', [small]);
  assert.deepEqual(result, [small]);
  assert.equal(result[0]?.path, undefined);
});

test('SessionAttachmentSpiller.spillFiles：大附件外置、同批小附件原样保留', async () => {
  const dir = makeTempDir();
  const spiller = new SessionAttachmentSpiller(dir);
  const big: FileAttachment = {
    name: 'shot.png',
    mediaType: 'image/png',
    data: 'A'.repeat(64 * 1024 + 4),
  };
  const small: FileAttachment = { name: 'note.txt', mediaType: 'text/plain', data: 'aGk=' };
  const result = await spiller.spillFiles('s1', [big, small]);
  assert.match(result[0]?.path ?? '', /^attachments\/[0-9a-f]{64}\.png$/u);
  assert.equal(result[0]?.data, undefined);
  assert.deepEqual(result[1], small, '小附件不因同批有大附件而被改写');
});
