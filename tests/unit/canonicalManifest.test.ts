/** CanonicalManifest 字节级 golden（收敛到 Canonical.stableStringify 后签名口径不变）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CanonicalManifest } from '../../src/kernel/plugin/canonicalManifest.ts';
import { DigestEquals } from '../../src/kernel/util/digestEquals.ts';

test('CanonicalManifest.of：剔除签名字段 + 每层键排序 + undefined 省略', () => {
  const value = {
    b: 1,
    a: { d: 2, c: 3 },
    signature: 'ignored',
    signatureEd25519: 'ignored',
    arr: [undefined, 1, { z: 1, y: 2 }],
    skipped: undefined,
  };
  assert.equal(
    CanonicalManifest.of(value),
    '{"a":{"c":3,"d":2},"arr":[null,1,{"y":2,"z":1}],"b":1}',
  );
});

test('DigestEquals：等长同值 true，长度/内容/非法 hex 均 false', () => {
  const a = 'a'.repeat(64);
  assert.equal(DigestEquals.same(a, a), true);
  assert.equal(DigestEquals.same(a, 'b'.repeat(64)), false);
  assert.equal(DigestEquals.same(a, 'a'.repeat(63)), false);
  assert.equal(DigestEquals.same(a, 'zz'.repeat(32)), false);
  assert.equal(DigestEquals.same('', ''), false);
});
