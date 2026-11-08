/**
 * 单元测试：隔离阶梯生产装配工厂（内核内置 wasm 后端可达，OS 档仍缺省不可达）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { IsolationLadderFactory } from '../../src/kernel/adapters/isolation/isolationLadderFactory.ts';

test('isolation-ladder-factory: builtin 让 wasm 档可达，未提供 os 后端仍 fail-closed', () => {
  const ladder = IsolationLadderFactory.builtin();
  assert.equal(ladder.available('in-process'), true);
  assert.equal(ladder.available('vm'), true);
  assert.equal(ladder.available('wasm'), true, '内置 BuiltinWasmRunner 必须让 wasm 档可达');
  assert.equal(ladder.available('os-sandbox'), false, '未注入 osRunner 时不得假装有 OS 沙箱');
});
