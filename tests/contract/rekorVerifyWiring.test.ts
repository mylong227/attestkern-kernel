/**
 * 契约测试：真实 Rekor 离线复核能力经 `@attestkern/kernel/receipts` 子路径可发现、可执行；
 * `rekor:verify --selfcheck` CLI 与内核复核器对同一真实 fixture 结论一致（拒绝"文档写了却拿不到"）。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { RekorOfflineVerifier } from '../../src/receipts.ts';
import type { RekorEntry, RekorVerdict, RekorProblemCode } from '../../src/receipts.ts';

const fixtureDir = fileURLToPath(new URL('../fixtures/', import.meta.url));
const raw = JSON.parse(readFileSync(`${fixtureDir}rekor-v1-entry.json`, 'utf8')) as Record<string, RekorEntry>;
const uuid = Object.keys(raw)[0]!;
const key = readFileSync(`${fixtureDir}rekor-v1-publickey.pem`, 'utf8');
const CLI = fileURLToPath(new URL('../../scripts/verifyRekor.ts', import.meta.url));

test('公开子路径可导入复核器与全部类型，对真实条目结论通过', () => {
  const verdict: RekorVerdict = RekorOfflineVerifier.verify(uuid, raw[uuid]!, key);
  assert.equal(verdict.valid, true);
  const code: RekorProblemCode = 'shape-invalid';
  assert.equal(typeof code, 'string');
});

test('CLI --selfcheck 与内核结论一致，退出码 0', () => {
  const result = spawnSync(process.execPath, [CLI, '--selfcheck'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[rekor\] OK/u);
});

test('CLI 复核篡改条目退出码 1 且打印机读问题码', () => {
  const clone = JSON.parse(JSON.stringify(raw)) as Record<string, { body: string }>;
  const bytes = Buffer.from(clone[uuid]!.body, 'base64');
  bytes[10] = bytes[10]! ^ 0x01;
  clone[uuid]!.body = bytes.toString('base64');
  // 写到临时路径
  const dir = mkdtempSync(join(tmpdir(), 'rekor-wire-'));
  try {
    const entryPath = join(dir, 'entry.json');
    writeFileSync(entryPath, JSON.stringify(clone));
    const result = spawnSync(process.execPath, [CLI, entryPath, `${fixtureDir}rekor-v1-publickey.pem`], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /leaf-mismatch/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
