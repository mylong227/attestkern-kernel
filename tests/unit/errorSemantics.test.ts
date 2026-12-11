/**
 * 语义错误码（CR F-19 第一批）：高价值失败类别不再一律 `UNKNOWN`。
 *
 * 判据：路径越界 / 会话占用 / 存档损坏 / 超时 / 参数非法各有稳定码，
 * 且实际抛错点确实携带对应码（不是只加进目录）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { ErrorCode, AttestError } from '../../src/contracts/errors/attestError.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { Session } from '../../src/kernel/core/session/session.ts';

const codeOf = (error: unknown): string | undefined =>
  (error as { readonly code?: string } | undefined)?.code;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('错误码目录：语义码齐备且互不相同', () => {
  const values = Object.values(ErrorCode);
  assert.deepEqual(
    [
      ErrorCode.PATH_OUTSIDE_WORKSPACE,
      ErrorCode.SESSION_BUSY,
      ErrorCode.STORAGE_CORRUPT,
      ErrorCode.INVALID_ARGUMENT,
      ErrorCode.TIMEOUT,
      ErrorCode.NOT_FOUND,
      ErrorCode.NOT_READY,
      ErrorCode.LIMIT_EXCEEDED,
      ErrorCode.NOT_SUPPORTED,
      ErrorCode.VERIFICATION_FAILED,
      ErrorCode.NETWORK_ERROR,
      ErrorCode.ALREADY_EXISTS,
      ErrorCode.CONFLICT,
      ErrorCode.NOT_CONFIGURED,
      ErrorCode.INTERNAL_ERROR,
    ],
    [
      'PATH_OUTSIDE_WORKSPACE',
      'SESSION_BUSY',
      'STORAGE_CORRUPT',
      'INVALID_ARGUMENT',
      'TIMEOUT',
      'NOT_FOUND',
      'NOT_READY',
      'LIMIT_EXCEEDED',
      'NOT_SUPPORTED',
      'VERIFICATION_FAILED',
      'NETWORK_ERROR',
      'ALREADY_EXISTS',
      'CONFLICT',
      'NOT_CONFIGURED',
      'INTERNAL_ERROR',
    ],
  );
  assert.equal(new Set(values).size, values.length, '错误码不得重复');
});

test('会话并发附加：抛 SESSION_BUSY 而不是 UNKNOWN', () => {
  const session = new Session('s1');
  session.attachTurn({} as never);
  assert.throws(
    () => session.attachTurn({} as never),
    (error: unknown) => codeOf(error) === ErrorCode.SESSION_BUSY,
  );
});

test('存档损坏：抛 STORAGE_CORRUPT 而不是 UNKNOWN', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-error-semantics-'));
  roots.push(root);
  writeFileSync(join(root, 's1.jsonl'), '{"ok":1}\nnot-json\n', 'utf8');
  const storage = new JsonlStorage(root);
  await assert.rejects(
    () => storage.load('s1'),
    (error: unknown) => codeOf(error) === ErrorCode.STORAGE_CORRUPT,
  );
});

test('AttestError 仍可携带旧码（向后兼容）', () => {
  assert.equal(new AttestError(ErrorCode.UNKNOWN, 'x').code, 'UNKNOWN');
});
