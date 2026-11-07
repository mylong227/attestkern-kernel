/** ErrorMessage.of 的取值矩阵（收敛 89 处内联提取后的单一实现）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ErrorMessage } from '../../src/kernel/util/errorMessage.ts';

test('ErrorMessage.of：Error / 字符串 / 带 message 对象 / 原始值', () => {
  assert.equal(ErrorMessage.of(new Error('boom')), 'boom');
  assert.equal(ErrorMessage.of('plain'), 'plain');
  assert.equal(ErrorMessage.of({ message: 'from-object' }), 'from-object');
  assert.equal(ErrorMessage.of({ code: 1 }), '[object Object]');
  assert.equal(ErrorMessage.of(null), 'null');
  assert.equal(ErrorMessage.of(undefined), 'undefined');
});
