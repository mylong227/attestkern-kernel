import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { HashChainSequenceVerifier } from '../../src/kernel/util/hashChainSequenceVerifier.ts';
import { HashChain } from '../../src/kernel/util/hashChain.ts';
import { JsonlTailScanner } from '../../src/kernel/util/jsonlTailScanner.ts';

test('JsonlTailScanner：分块、截断、残行与非法窗口边界', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-jsonl-scanner-'));
  try {
    const path = join(root, 'audit.log');
    writeFileSync(path, `${'x'.repeat(100)}\n{"ok":true}\n`);
    const truncated = JsonlTailScanner.scan(path, 20);
    assert.equal(truncated.truncated, true);
    assert.deepEqual(truncated.lines, ['{"ok":true}']);

    writeFileSync(path, `${'a'.repeat(70_000)}\nlast\n`);
    const chunked = JsonlTailScanner.scan(path, 80_000);
    assert.equal(chunked.unterminated, false);
    assert.equal(chunked.lines.at(-1), 'last');

    writeFileSync(path, '{"unterminated":true}');
    assert.equal(JsonlTailScanner.scan(path, 100).unterminated, true);
    assert.throws(
      () => JsonlTailScanner.scan(path, 0),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    const direct = new (JsonlTailScanner as unknown as new () => object)();
    assert.equal(typeof direct, 'object');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('HashChainSequenceVerifier：数量不一致与直接构造边界', () => {
  const checked = HashChainSequenceVerifier.verify([{}], [], {
    firstSeq: 1,
    firstPrev: HashChain.GENESIS,
    canonicalOf: () => '{}',
    sep: '\u0000',
  });
  assert.deepEqual(checked, {
    ok: false,
    brokenAt: 1,
    reason: '链字段数量与记录数量不一致',
  });
  const direct = new (HashChainSequenceVerifier as unknown as new () => object)();
  assert.equal(typeof direct, 'object');
});
