/**
 * 单元测试：shapeGuard 组合子（声明式形状守卫的地基）。
 *
 * 审计链五处复核器（auditPack / auditBundle / disclosurePack / executionCertificate /
 * executionGraph）的形状判定全部踩在这组组合子上——这里钉住每个组合子的边界语义：
 * 缺键裁决、null/undefined 分流、数组排除、枚举与正则。
 */
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';

import {
  arrayOf,
  isArray,
  isInteger,
  isNonNegativeInt,
  isObject,
  isString,
  literal,
  matching,
  nullable,
  objectOf,
  optional,
} from '../../src/kernel/util/shapeGuard.ts';

describe('shapeGuard 叶子组合子', () => {
  it('isObject 收窄普通对象，排除 null 与数组', () => {
    assert.equal(isObject({}), true);
    assert.equal(isObject({ a: 1 }), true);
    assert.equal(isObject(null), false);
    assert.equal(isObject([]), false);
    assert.equal(isObject('x'), false);
  });

  it('isInteger / isNonNegativeInt 分流整性与符号', () => {
    assert.equal(isInteger(3), true);
    assert.equal(isInteger(3.5), false);
    assert.equal(isInteger('3'), false);
    assert.equal(isNonNegativeInt(0), true);
    assert.equal(isNonNegativeInt(-1), false);
  });

  it('isArray / literal / matching', () => {
    assert.equal(isArray([1]), true);
    assert.equal(isArray({ length: 1 }), false);
    const alg = literal('EdDSA', 'ES256');
    assert.equal(alg('EdDSA'), true);
    assert.equal(alg('RS256'), false);
    const hex = matching(/^[0-9a-f]{4}$/u);
    assert.equal(hex('0af0'), true);
    assert.equal(hex('0AF0'), false);
    assert.equal(hex(42), false);
  });
});

describe('shapeGuard 构造组合子', () => {
  it('objectOf：缺键按 undefined 裁决——必填拒绝、optional 放缺席、nullable 只放显式 null', () => {
    const shape = objectOf({
      required: isString,
      maybe: optional(isString),
      nullableField: nullable(isString),
    });
    assert.equal(shape({ required: 'a', nullableField: null }), true);
    assert.equal(shape({ required: 'a', maybe: undefined, nullableField: null }), true);
    assert.equal(shape({ required: 'a', maybe: 'x', nullableField: null }), true);
    assert.equal(shape({ required: 'a', maybe: 'x', nullableField: undefined }), false, 'undefined ≠ null ⇒ 拒');
    assert.equal(shape({ required: 'a', maybe: 'x' }), false, '缺 nullable 键 ⇒ undefined ⇒ 拒');
    assert.equal(shape({ maybe: 'x', nullableField: null }), false, '缺必填键 ⇒ 拒');
    assert.equal(shape({ required: 1, maybe: 'x', nullableField: null }), false);
    assert.equal(shape(null), false);
    assert.equal(shape([1]), false);
  });

  it('objectOf：多余字段不拒（与旧守卫一致——只核声明字段）', () => {
    const shape = objectOf({ a: isString });
    assert.equal(shape({ a: 'x', extra: { nested: true } }), true);
  });

  it('arrayOf：逐元素裁决，空数组 vacuous 通过', () => {
    const shape = arrayOf(literal('rfc3161', 'ots'));
    assert.equal(shape([]), true);
    assert.equal(shape(['rfc3161', 'ots']), true);
    assert.equal(shape(['rfc3161', 'ots2']), false);
    assert.equal(shape('rfc3161'), false);
  });

  it('objectOf 推断类型：schema 即类型表（编译期收窄）', () => {
    const shape = objectOf({ seq: isInteger, id: isString });
    const value: unknown = { seq: 1, id: 'a' };
    if (shape(value)) {
      // 收窄生效：编译期即可访问字段。
      expect(value.seq).toEqual(1);
      expect(value.id).toEqual('a');
    } else {
      assert.fail('应通过');
    }
  });
});
