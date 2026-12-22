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

test('限额切片按数据文件声明全部键与默认值，拒绝未知路径并冻结嵌套结果', () => {
  const slice = runtimeLimits.slice;
  const limits = slice.parse({ tools: { shellQueueTotal: 7 } });
  assert.equal(limits.tools.shellQueueTotal, 7);
  assert.equal(limits.http.maxConnections, data.http!.maxConnections!.value);
  assert.ok(Object.isFrozen(limits) && Object.isFrozen(limits.tools));
  for (const [section, entries] of Object.entries(data)) {
    for (const [key, entry] of Object.entries(entries)) {
      if (entry.env) assert.ok(slice.envKeys.includes(entry.env));
      assert.equal(slice.tryParse({ [section]: { [key]: 0 } }), undefined, `${section}.${key}`);
    }
  }
  assert.throws(() => runtimeLimits.resolve({ tools: { badKey: 1 } } as never, {}), /badKey/);
  assert.throws(() => runtimeLimits.resolve({ unknownGroup: {} } as never, {}), /unknownGroup/);
  assert.equal(slice.tryParse({ http: null }), undefined);
  assert.equal(new Set(slice.envKeys).size, slice.envKeys.length);
});

test('Shell 限额和媒体并发从同一切片读取，显式值优先，错误环境值仅回退对应键', () => {
  const env = {
    ATTESTKERN_SHELL_CONCURRENCY: '3',
    ATTESTKERN_SHELL_QUEUE_PER_SESSION: '12',
    ATTESTKERN_SHELL_QUEUE_TOTAL: '48',
    ATTESTKERN_MEDIA_PROCESS_CONCURRENCY: '2',
  };
  const first = runtimeLimits.resolve({}, env);
  assert.equal(first.tools.shellConcurrency, 3);
  assert.equal(first.tools.shellQueuePerSession, 12);
  assert.equal(first.tools.shellQueueTotal, 48);
  assert.equal(first.media.processConcurrency, 2);
  const override = { tools: { shellConcurrency: 7 }, media: { processConcurrency: 6 } };
  const second = runtimeLimits.resolve(override, env);
  assert.equal(second.tools.shellConcurrency, 7);
  assert.equal(second.media.processConcurrency, 6);
  assert.equal(first.media.processConcurrency, 2);
  env.ATTESTKERN_SHELL_QUEUE_TOTAL = '1.5';
  env.ATTESTKERN_MEDIA_PROCESS_CONCURRENCY = '65';
  const fallback = runtimeLimits.resolve({}, env);
  assert.equal(fallback.tools.shellQueueTotal, runtimeLimits.defaults().tools.shellQueueTotal);
  assert.equal(fallback.media.processConcurrency, runtimeLimits.defaults().media.processConcurrency);
  assert.equal(fallback.tools.shellConcurrency, 3);
  assert.throws(() => runtimeLimits.resolve({ media: { processConcurrency: 65 } }, env), /processConcurrency/);
  assert.throws(() => runtimeLimits.resolve({ tools: { shellQueueTotal: 0 } }, env), /shellQueueTotal/);
});
