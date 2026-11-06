/**
 * 属性判据：JCS 规范化（代数不变量）。
 *
 * 钉的不是某组向量，而是四条对**任意 JSON 值**都必须成立的性质：
 *  1. 幂等：`Jcs.serialize(parse(Jcs.serialize(v))) === Jcs.serialize(v)`；
 *  2. 键序无关：同一对象的插入顺序不同，规范化字节相同；
 *  3. 输出是良构 JSON / 良构 UTF-8（孤立代理项被转义，不产生替换字符）；
 *  4. 数字与 `JSON.stringify` 的 ECMAScript 口径一致（含 `-0 → 0`）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Jcs } from '../../src/receipts.ts';
import { property } from './harness.ts';

test('math.jcs.idempotent：任意 JSON 值规范化后再次规范化不变', () => {
  property('jcs 幂等', 0x51c5, 200, (random) => {
    const value = random.json(3);
    const canonical = Jcs.serialize(value);
    assert.equal(Jcs.serialize(JSON.parse(canonical)), canonical);
  });
});

test('math.jcs.key-order：键插入顺序不影响规范化字节', () => {
  property('jcs 键序无关', 0x0b1e, 200, (random) => {
    const count = random.int(0, 8);
    const entries: [string, unknown][] = [];
    for (let index = 0; index < count; index += 1) {
      entries.push([`k${String(random.int(0, 5))}_${String(index)}`, random.json(2)]);
    }
    const forward: Record<string, unknown> = {};
    for (const [key, item] of entries) forward[key] = item;
    const backward: Record<string, unknown> = {};
    for (const [key, item] of [...entries].reverse()) backward[key] = item;
    assert.equal(Jcs.serialize(backward), Jcs.serialize(forward));
  });
});

test('math.jcs.wellformed：输出可被 JSON.parse 且 UTF-8 无替换字符', () => {
  property('jcs 良构', 0xf00d, 200, (random) => {
    const canonical = Jcs.serialize(random.json(3));
    assert.equal(canonical.includes('\uFFFD'), false, '不得产生 U+FFFD 替换字符');
    assert.equal(Buffer.from(canonical, 'utf8').toString('utf8'), canonical);
    assert.doesNotThrow(() => JSON.parse(canonical));
  });
});

test('math.jcs.number：数字口径与 JSON.stringify 一致', () => {
  property('jcs 数字', 0x1234, 200, (random) => {
    const value = random.bool()
      ? random.int(-1_000_000, 1_000_000)
      : random.int(-1_000_000, 1_000_000) / 1000;
    assert.equal(Jcs.serialize(value), JSON.stringify(value));
  });
});
