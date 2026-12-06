/**
 * wave7 / cov-x：`defaults/ssrf.json` 残缺时的模块级 fail-closed。
 *
 * 这两条判据只在**模块加载期**求值，故本文件 mock 内建数据加载器后用动态 import 触发重新求值；
 * 断言抛错而不是静默退化成空表（空表 = 护栏看着还在、实际更松）。
 */
import assert from 'node:assert/strict';
import { beforeEach, test, vi } from 'vitest';

/** 可控的 `defaults/ssrf.json` 内容。 */
const state = vi.hoisted(() => ({
  value: {
    metadataHosts: ['metadata.example'],
    internalSuffixes: ['.corp'],
    ipv4Blocks: [['10.0.0.0', 8]],
  } as unknown,
}));

vi.mock('../../../../src/kernel/util/builtinDefaults.ts', () => ({
  builtinDefaults: {
    json: (): unknown => state.value,
  },
}));

const SSRF_MODULE = '../../../../src/kernel/security/ssrfPolicy.ts';

beforeEach(() => {
  vi.resetModules();
});

test('defaults/ssrf.json 顶层不是对象 ⇒ 加载期抛错', async () => {
  state.value = ['not-an-object'];
  await assert.rejects(import(SSRF_MODULE), /顶层应为对象/u);
});

test('defaults/ssrf.json 缺字段 ⇒ 加载期抛错并点名缺失段', async () => {
  state.value = { metadataHosts: ['a.example'], internalSuffixes: ['.corp'] };
  await assert.rejects(import(SSRF_MODULE), /必须同时给出/u);
});
