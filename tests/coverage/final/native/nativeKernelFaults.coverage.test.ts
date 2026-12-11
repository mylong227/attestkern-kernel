/**
 * 分域覆盖率收口 · native：`NativeKernel` 加载期容错分支。
 *
 * 覆盖：`createRequire` 抛**非 Error**（String 化 failure）、插件未导出 `call`、
 * 以及 `getRoot()` 在原生响应缺 `root` 字段时回落空串。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  mode: 'throw-string' as 'throw-string' | 'no-call' | 'stub',
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: string) => (path.endsWith('attestkern_napi.node') ? true : actual.existsSync(path)),
  };
});

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();
  return {
    ...actual,
    createRequire: () => (): unknown => {
      if (state.mode === 'throw-string') throw 'native-load-string-failure';
      if (state.mode === 'no-call') return {};
      return { call: (): string => JSON.stringify({ ok: true }) };
    },
  };
});

import { NativeKernel } from '../../../../src/kernel/native/nativeKernel.ts';

test('NativeKernel：require 抛非 Error ⇒ 不可用且 failureReason 为 String 化文本', () => {
  state.mode = 'throw-string';
  const kernel = new NativeKernel();
  assert.equal(kernel.available(), false);
  assert.equal(kernel.failureReason(), 'native-load-string-failure');
});

test('NativeKernel：插件未导出 call ⇒ 判不可用（点名原因）', () => {
  state.mode = 'no-call';
  const kernel = new NativeKernel();
  assert.equal(kernel.available(), false);
  assert.match(kernel.failureReason() ?? '', /未导出 call/u);
});

test('NativeKernel.getRoot：原生响应缺 root 字段 ⇒ 回落空串', () => {
  state.mode = 'stub';
  const kernel = new NativeKernel();
  assert.equal(kernel.available(), true);
  assert.equal(kernel.getRoot(), '');
});
