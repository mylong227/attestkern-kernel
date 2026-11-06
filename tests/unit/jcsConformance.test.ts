/**
 * 单元测试：JCS（RFC 8785）一致性（m5-jcs-conformance）。
 *
 * 向量取自 RFC 8785 附录（数字序列化 / 字符串转义 / 码元序键排序 / 字面量）。
 * 判据是**逐字节**一致——回执链哈希建立在规范化字节上，一个字节不同 = 复核失败。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { Jcs, JcsError } from '../../src/kernel/receipts/jcs.ts';

describe('JCS RFC 8785 conformance', () => {
  test('向量 1（附录 B）：数字 / 字符串 / 字面量混合对象逐字节一致', () => {
    // 键序按码元：literals < numbers < string
    const input = {
      numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 0.000000000000000000000000001],
      string: '€$\u000f\nA\'B"\\\\"/',
      literals: [null, true, false],
    };
    assert.equal(
      Jcs.serialize(input),
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],' +
        '"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
    );
  });

  test('向量 2（码元序键排序）：控制字符 / 数字 / 非 ASCII / BMP 键的顺序', () => {
    // UTF-16 首码元：\r=0x0D < "1"=0x31 < "emoji"=0x65 < \u0080=0x80 < \u20ac=0x20AC < \u00f6=0xF6? 不——
    // \u00f6 的码元 0xF6 > 0x80，但 \ufb33=0xFB33 最大。期望序：\r < 1 < emoji < \u0080 < €(20AC) < ö(F6) < דּ(FB33)。
    const input = {
      '€': 'Euro Sign',
      '\r': 'Carriage Return',
      'דּ': 'Hebrew Letter Dalet With Dagesh',
      '1': 'One',
      '\u0080': 'Control',
      'ö': 'Latin Small Letter O With Diaeresis',
      emoji: 'Non-BMP Unicode',
    };
    const out = Jcs.serialize(input);
    const indexOfKey = (key: string): number => out.indexOf(`"${key}":`);
    const order = ['\r', '1', 'emoji', '\u0080', 'ö', '€', 'דּ'].map(indexOfKey);
    for (let i = 1; i < order.length; i++) {
      assert.ok(
        (order[i - 1] ?? 0) < (order[i] ?? 0),
        `键序错误：第 ${String(i)} 位（${String(order[i - 1])} >= ${String(order[i])}）\n${out}`,
      );
    }
  });

  test('向量 3：字符串转义（引号 / 反斜杠 / 控制字符 / 保留缩写）', () => {
    assert.equal(Jcs.serialize({ s: '"\\/\b\f\n\r\t"' }), '{"s":"\\"\\\\/\\b\\f\\n\\r\\t\\""}');
  });

  test('向量 4：-0 归一为 0（ECMAScript Number::toString）', () => {
    assert.equal(Jcs.serialize({ z: -0 }), '{"z":0}');
  });

  test('向量 5：嵌套结构保持数组序、对象键排序、深度组合', () => {
    const input = {
      outer: { z: 1, a: [2, { y: true, b: null }] },
      'k': [1, 2, 3],
    };
    assert.equal(Jcs.serialize(input), '{"k":[1,2,3],"outer":{"a":[2,{"b":null,"y":true}],"z":1}}');
  });

  test('向量 6（解析等价类）：语义相同的两个 JSON 产生同一字节', () => {
    // 复核场景：签发方与收证方从不同 JSON 文本解析出同构对象 → JCS 字节必须一致。
    const a: unknown = JSON.parse('{"b":2,"a":1}');
    const b: unknown = JSON.parse('{"a":1,"b":2}');
    assert.equal(Jcs.serialize(a), Jcs.serialize(b));
  });

  test('fail-closed：NaN / Infinity / 顶层 undefined / 函数 抛 JcsError', () => {
    assert.throws(() => Jcs.serialize({ x: Number.NaN }), JcsError);
    assert.throws(() => Jcs.serialize({ x: Number.POSITIVE_INFINITY }), JcsError);
    assert.throws(() => Jcs.serialize(undefined), JcsError);
    assert.throws(() => Jcs.serialize({ f: () => 1 }), JcsError);
    // 对象字段里的 undefined 按 JSON 值域跳过（与 JSON.stringify 一致）
    assert.equal(Jcs.serialize({ a: undefined, b: 1 }), '{"b":1}');
  });
});
