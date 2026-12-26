import assert from 'node:assert/strict';
import { test, expectTypeOf } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { HashChainSequenceVerifier } from '../../src/kernel/receipts/hashChainSequenceVerifier.ts';
import { HashChain } from '../../src/kernel/receipts/hashChain.ts';
import { JsonlTailScanner } from '../../src/kernel/receipts/auditLog/jsonlTailScanner.ts';

test('JsonlTailScanner：分块、截断、残行与非法窗口边界', () => {
  const scanner = new JsonlTailScanner();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-jsonl-scanner-'));
  try {
    const path = join(root, 'audit.log');
    writeFileSync(path, `${'x'.repeat(100)}\n{"ok":true}\n`);
    const truncated = scanner.scan(path, 20);
    assert.equal(truncated.truncated, true);
    assert.deepEqual(truncated.lines, ['{"ok":true}']);

    writeFileSync(path, `${'a'.repeat(70_000)}\nlast\n`);
    const chunked = scanner.scan(path, 80_000);
    assert.equal(chunked.unterminated, false);
    assert.equal(chunked.lines.at(-1), 'last');

    writeFileSync(path, '{"unterminated":true}');
    assert.equal(scanner.scan(path, 100).unterminated, true);
    assert.throws(
      () => scanner.scan(path, 0),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.ok(scanner instanceof JsonlTailScanner);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('JsonlTailScanner：文件并发缩短时停止读取，保留残行标记并释放句柄', () => {
  const closed: number[] = [];
  const scanner = new JsonlTailScanner({
    open: () => 17,
    size: () => 100,
    read: (_fd, buffer, _offset, _length, position) => position === 0 ? buffer.write('one\ntwo') : 0,
    close: (fd) => { closed.push(fd); },
  });
  assert.deepEqual(scanner.scan('audit.log', 100), {
    lines: ['one'], truncated: false, unterminated: true,
  });
  const failure = new Error('consumer failed');
  assert.throws(() => scanner.scanEach('audit.log', 100, () => { throw failure; }), failure);
  assert.deepEqual(closed, [17, 17]);
});

test('HashChainSequenceVerifier：空序列匹配，缺少链字段时报告第一条位置', () => {
  expectTypeOf(HashChainSequenceVerifier).not.toExtend<new () => object>();
  const options = {
    firstSeq: 1,
    firstPrev: HashChain.GENESIS,
    canonicalOf: () => '{}',
    sep: '\u0000',
  };
  assert.deepEqual(HashChainSequenceVerifier.verify([], [], options), { ok: true });
  assert.deepEqual(HashChainSequenceVerifier.verify([{}], [], options), {
    ok: false,
    brokenAt: 1,
    reason: '链字段数量与记录数量不一致',
  });
});
