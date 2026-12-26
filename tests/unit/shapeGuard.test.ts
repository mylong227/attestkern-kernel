/**
 * 单元测试：Shape 组合子（声明式形状守卫的地基）。
 *
 * 审计链五处复核器（auditPack / auditBundle / disclosurePack / executionCertificate /
 * executionGraph）的形状判定全部踩在这组组合子上——这里钉住每个组合子的边界语义：
 * 缺键裁决、null/undefined 分流、数组排除、枚举与正则。
 */
import assert from 'node:assert/strict';
import { describe, expect, it, expectTypeOf } from 'vitest';

import { Shape } from '../../src/foundation/shape/shape.ts';

describe('Shape 叶子组合子', () => {
  it('nonEmptyArrayOf 同时要求有元素且每个元素都符合约束', () => {
    expectTypeOf(Shape).not.toExtend<new () => object>();
    const names = Shape.nonEmptyArrayOf(Shape.isString);
    assert.equal(names(['a', 'b']), true);
    assert.equal(names([]), false);
    assert.equal(names(['a', null]), false);
  });

  it('isObject 收窄普通对象，排除 null 与数组', () => {
    assert.equal(Shape.isObject({}), true);
    assert.equal(Shape.isObject({ a: 1 }), true);
    assert.equal(Shape.isObject(null), false);
    assert.equal(Shape.isObject([]), false);
    assert.equal(Shape.isObject('x'), false);
  });

  it('isInteger / isNonNegativeInt 分流整性与符号', () => {
    assert.equal(Shape.isInteger(3), true);
    assert.equal(Shape.isInteger(3.5), false);
    assert.equal(Shape.isInteger('3'), false);
    assert.equal(Shape.isNonNegativeInt(0), true);
    assert.equal(Shape.isNonNegativeInt(-1), false);
  });

  it('isArray / literal / matching', () => {
    assert.equal(Shape.isArray([1]), true);
    assert.equal(Shape.isArray({ length: 1 }), false);
    const alg = Shape.literal('EdDSA', 'ES256');
    assert.equal(alg('EdDSA'), true);
    assert.equal(alg('RS256'), false);
    const hex = Shape.matching(/^[0-9a-f]{4}$/u);
    assert.equal(hex('0af0'), true);
    assert.equal(hex('0AF0'), false);
    assert.equal(hex(42), false);
  });
});

describe('Shape 构造组合子', () => {
  it('objectOf：缺键按 undefined 裁决——必填拒绝、optional 放缺席、nullable 只放显式 null', () => {
    const shape = Shape.objectOf({
      required: Shape.isString,
      maybe: Shape.optional(Shape.isString),
      nullableField: Shape.nullable(Shape.isString),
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
    const shape = Shape.objectOf({ a: Shape.isString });
    assert.equal(shape({ a: 'x', extra: { nested: true } }), true);
  });

  it('arrayOf：逐元素裁决，空数组 vacuous 通过', () => {
    const shape = Shape.arrayOf(Shape.literal('rfc3161', 'ots'));
    assert.equal(shape([]), true);
    assert.equal(shape(['rfc3161', 'ots']), true);
    assert.equal(shape(['rfc3161', 'ots2']), false);
    assert.equal(shape('rfc3161'), false);
  });

  it('objectOf 推断类型：schema 即类型表（编译期收窄）', () => {
    const shape = Shape.objectOf({ seq: Shape.isInteger, id: Shape.isString });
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
