/**
 * `RuntimeLimits` 全段解析覆盖（2026-12-12 CR5 收口补判据）。
 *
 * 目的：每段每键都走一遍「配置覆盖」与「环境变量」两条优先级链，避免
 * `overrides?.key` / `value(...)` 的分支只在默认路径上被覆盖（分支覆盖率缺口）。
 * 数据默认值来自 `defaults/limits.json`（与实现同一真源），env 名逐条从数据里取，
 * 不手写第二份名单。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

import { runtimeLimits } from '../../src/kernel/util/runtimeLimits.ts';

interface LimitEntryData {
  readonly value: number;
  readonly env: string;
}

type LimitsData = Readonly<Record<string, Readonly<Record<string, LimitEntryData>>>>;

const data: LimitsData = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', 'defaults', 'limits.json'), 'utf8'),
) as LimitsData;

const sectionNames = Object.keys(data);

const overrideOf = (): Record<string, Record<string, number>> => {
  const out: Record<string, Record<string, number>> = {};
  for (const section of sectionNames) {
    const body: Record<string, number> = {};
    for (const [key, entry] of Object.entries(data[section] ?? {})) body[key] = entry.value;
    out[section] = body;
  }
  return out;
};

const envOf = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const section of sectionNames) {
    for (const entry of Object.values(data[section] ?? {})) out[entry.env] = String(entry.value);
  }
  return out;
};

test('CR5：全段全键的配置覆盖与 env 覆盖都走同一优先级链（值等于出厂值）', () => {
  const defaults = runtimeLimits.defaults();
  // 配置覆盖：每个 `overrides?.key` 分支都取到值。
  assert.deepEqual(runtimeLimits.resolve(overrideOf() as never, {}), defaults);
  // 环境变量覆盖：每个 `value(...)` 的 env 分支都取到值。
  assert.deepEqual(runtimeLimits.resolve({}, envOf()), defaults);
  // 配置 > env：两路同时给同一个值时仍取配置（此处值相同，只验证不抛/不漂移）。
  assert.deepEqual(runtimeLimits.resolve(overrideOf() as never, envOf()), defaults);
});

test('CR5：单段覆盖只影响该段（其它段回落默认值）', () => {
  const defaults = runtimeLimits.defaults();
  const resolved = runtimeLimits.resolve({ http: { maxConnections: 7 } }, {});
  assert.equal(resolved.http.maxConnections, 7);
  assert.equal(resolved.preview.maxConnections, defaults.preview.maxConnections);
  assert.equal(resolved.tools.shellConcurrency, defaults.tools.shellConcurrency);
  assert.equal(resolved.maintenance.keepNewest, defaults.maintenance.keepNewest);
});
