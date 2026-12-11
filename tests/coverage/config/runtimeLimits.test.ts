/**
 * 域 B 覆盖补测：`RuntimeLimits`（`util/runtimeLimits.ts`）——运维限制的数据化实现。
 *
 * 两个面必须分清：
 * - **配置校验**（`validateConfig`）只报「写错了」，返回消息不抛；
 * - **生效解析**（`resolve` / constructor）对非法值一律抛错并点名来源（配置路径或环境变量名），
 *   绝不静默回落——静默回落会让「以为调过了」变成最难查的那类配置错误。
 *
 * 隔离：env 一律注入 `resolve(config, env)`；构造期数据用 `defaults/limits.json` 的深拷贝改坏，
 * 不触碰真实 `process.env` 与磁盘文件。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { builtinDefaults } from '../../../src/kernel/util/builtinDefaults.ts';
import { RuntimeLimits, runtimeLimits } from '../../../src/kernel/util/runtimeLimits.ts';

/** 出厂数据的深拷贝（每个用例独立改坏，互不影响）。 */
const rawDefaults = (): Record<string, Record<string, Record<string, unknown>>> =>
  structuredClone(builtinDefaults.json('limits')) as Record<
    string,
    Record<string, Record<string, unknown>>
  >;

/** 断言抛错且消息含 `needle`。 */
const assertThrowsWith = (run: () => unknown, needle: string): void => {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(
      error.message.includes(needle),
      `错误消息应含「${needle}」，实际：${error.message}`,
    );
    return true;
  });
};

// ---------------------------------------------------------------------------
// defaults / resolve（优先级链）
// ---------------------------------------------------------------------------

test('RuntimeLimits：defaults() 给出每段每项都有值的完整表', () => {
  const defaults = runtimeLimits.defaults();
  assert.equal(typeof defaults.http.headersTimeoutMs, 'number');
  assert.equal(typeof defaults.preview.maxConnections, 'number');
  assert.equal(typeof defaults.tools.shellConcurrency, 'number');
  assert.equal(typeof defaults.browser.idleCloseMs, 'number');
  assert.equal(typeof defaults.lsp.requestTimeoutMs, 'number');
  assert.equal(typeof defaults.media.processConcurrency, 'number');
  assert.equal(typeof defaults.maintenance.keepNewest, 'number');
});

test('RuntimeLimits：resolve 优先级＝配置 > 环境变量 > 数据默认值', () => {
  const defaults = runtimeLimits.defaults();
  const key = 'http.headersTimeoutMs';
  const envName = 'ATTESTKERN_HTTP_HEADERS_TIMEOUT_MS';

  const fromDefaults = runtimeLimits.resolve({}, {});
  assert.equal(fromDefaults.http.headersTimeoutMs, defaults.http.headersTimeoutMs);

  const fromEnv = runtimeLimits.resolve({}, { [envName]: '12345' });
  assert.equal(fromEnv.http.headersTimeoutMs, 12_345);

  const fromConfig = runtimeLimits.resolve(
    { http: { headersTimeoutMs: 999 } },
    { [envName]: '12345' },
  );
  assert.equal(fromConfig.http.headersTimeoutMs, 999, '显式配置压过环境变量');
  assert.ok(runtimeLimits.defaults().http.headersTimeoutMs > 0);
  assert.ok(key.length > 0);
});

test('RuntimeLimits：空白环境变量按未设置处理（不把 0 当成显式值）', () => {
  const defaults = runtimeLimits.defaults();
  const resolved = runtimeLimits.resolve({}, { ATTESTKERN_HTTP_MAX_CONNECTIONS: '   ' });
  assert.equal(resolved.http.maxConnections, defaults.http.maxConnections);
});

test('RuntimeLimits：环境变量非整数 / 越界一律点名报错（不静默回落）', () => {
  assertThrowsWith(
    () => runtimeLimits.resolve({}, { ATTESTKERN_HTTP_MAX_CONNECTIONS: 'many' }),
    '环境变量 ATTESTKERN_HTTP_MAX_CONNECTIONS 应为整数',
  );
  assertThrowsWith(
    () => runtimeLimits.resolve({}, { ATTESTKERN_HTTP_MAX_CONNECTIONS: '1.5' }),
    '应为整数',
  );
  assertThrowsWith(
    () => runtimeLimits.resolve({}, { ATTESTKERN_HTTP_MAX_CONNECTIONS: '0' }),
    '应在',
  );
});

test('RuntimeLimits：配置值非整数 / 越界在解析期同样抛错（配置路径点名）', () => {
  assertThrowsWith(
    () => runtimeLimits.resolve({ http: { maxConnections: 1.5 } }, {}),
    'limits.http.maxConnections 应为整数',
  );
  assertThrowsWith(
    () => runtimeLimits.resolve({ http: { maxConnections: 1_000_001 } }, {}),
    'limits.http.maxConnections 应在',
  );
});

test('RuntimeLimits：maintenance 段不登记 env（维护不许因一个坏环境变量停摆）', () => {
  const defaults = runtimeLimits.defaults();
  const resolved = runtimeLimits.resolve({}, { ATTESTKERN_GC_KEEP: 'not-a-number' });
  assert.equal(resolved.maintenance.keepNewest, defaults.maintenance.keepNewest);
});

// ---------------------------------------------------------------------------
// validateConfig（返回消息，不抛）
// ---------------------------------------------------------------------------

test('RuntimeLimits.validateConfig：未声明 / 合法段返回 undefined', () => {
  assert.equal(RuntimeLimits.validateConfig(undefined), undefined);
  assert.equal(RuntimeLimits.validateConfig({}), undefined);
  assert.equal(RuntimeLimits.validateConfig({ http: { maxConnections: 8 } }), undefined);
  assert.equal(RuntimeLimits.validateConfig({ maintenance: { keepNewest: 3 } }), undefined);
});

test('RuntimeLimits.validateConfig：形状 / 未知段 / 未知键 / 非整数 / 越界逐条点名', () => {
  const messageOf = (raw: unknown): string => String(RuntimeLimits.validateConfig(raw));
  assert.ok(messageOf([]).includes('limits 应为对象'));
  assert.ok(messageOf({ nope: {} }).includes("含未知段 'nope'"));
  assert.ok(messageOf({ http: [] }).includes('limits.http 应为对象'));
  assert.ok(messageOf({ http: { nope: 1 } }).includes("含未知 key 'nope'"));
  assert.ok(messageOf({ http: { maxConnections: '8' } }).includes('应为整数'));
  assert.ok(messageOf({ http: { maxConnections: 0 } }).includes('应在'));
  assert.ok(messageOf({ media: { processConcurrency: 100 } }).includes('应在'));
});

// ---------------------------------------------------------------------------
// 构造期数据校验（fail-closed：数据坏 = 启动就炸，而不是运行期怪行为）
// ---------------------------------------------------------------------------

test('RuntimeLimits 构造：结构非法 / 未知段 / 段非对象 一律抛错', () => {
  assertThrowsWith(() => new RuntimeLimits(null), '应为对象');
  assertThrowsWith(() => new RuntimeLimits([]), '应为对象');

  const unknownSection = rawDefaults();
  unknownSection['nope'] = {};
  assertThrowsWith(() => new RuntimeLimits(unknownSection), "含未知段 'nope'");

  const badSection = rawDefaults();
  badSection['http'] = [] as unknown as Record<string, Record<string, unknown>>;
  assertThrowsWith(() => new RuntimeLimits(badSection), 'http 段应为对象');
});

test('RuntimeLimits 构造：缺键 / 未知键 / 记录形状错 一律抛错', () => {
  const missingKey = rawDefaults();
  delete missingKey['http']!['maxConnections'];
  assertThrowsWith(() => new RuntimeLimits(missingKey), '缺失');

  const unknownKey = rawDefaults();
  unknownKey['http']!['nope'] = { value: 1 };
  assertThrowsWith(() => new RuntimeLimits(unknownKey), "含未知键 'nope'");

  const badEntry = rawDefaults();
  badEntry['http']!['maxConnections'] = 'nope' as unknown as Record<string, unknown>;
  assertThrowsWith(() => new RuntimeLimits(badEntry), '应为对象（{ value, env?, notes? }）');

  const unknownField = rawDefaults();
  unknownField['http']!['maxConnections'] = { value: 8, unit: 'ms' };
  assertThrowsWith(() => new RuntimeLimits(unknownField), "含未知字段 'unit'");
});

test('RuntimeLimits 构造：值越界 / 非整数 一律抛错', () => {
  const outOfRange = rawDefaults();
  outOfRange['http']!['maxConnections'] = { value: 0 };
  assertThrowsWith(() => new RuntimeLimits(outOfRange), '应在');

  const notInteger = rawDefaults();
  notInteger['http']!['maxConnections'] = { value: 1.5 };
  assertThrowsWith(() => new RuntimeLimits(notInteger), '应为整数');
});

test('RuntimeLimits 构造：env 名非法 / 重复 / notes 非法 一律抛错', () => {
  const badEnv = rawDefaults();
  badEnv['http']!['maxConnections'] = { value: 8, env: 'bad name' };
  assertThrowsWith(() => new RuntimeLimits(badEnv), '应为形如 ATTESTKERN_XXX 的环境变量名');

  const duplicate = rawDefaults();
  duplicate['http']!['maxConnections'] = { value: 8, env: 'ATTESTKERN_SAME_ENV' };
  duplicate['http']!['maxBodyBytes'] = { value: 4096, env: 'ATTESTKERN_SAME_ENV' };
  assertThrowsWith(() => new RuntimeLimits(duplicate), '重复使用环境变量');

  const badNotes = rawDefaults();
  badNotes['http']!['maxConnections'] = { value: 8, notes: '  ' };
  assertThrowsWith(() => new RuntimeLimits(badNotes), 'notes 应为非空字符串');
});

test('RuntimeLimits 构造：缺整段 一律抛错（数据文件必须给全每段）', () => {
  const missingSection = rawDefaults();
  delete missingSection['lsp'];
  assertThrowsWith(() => new RuntimeLimits(missingSection), '缺少 lsp 段');
});

test('RuntimeLimits 构造：合法数据可解析，且 env 未配置时取数据值', () => {
  const custom = rawDefaults();
  custom['http']!['maxConnections'] = { value: 8, env: 'ATTESTKERN_TEST_MAX_CONNECTIONS', notes: '测试' };
  const limits = new RuntimeLimits(custom);
  assert.equal(limits.resolve({}, {}).http.maxConnections, 8);
  assert.equal(limits.resolve({}, { ATTESTKERN_TEST_MAX_CONNECTIONS: '16' }).http.maxConnections, 16);
});

test('RuntimeLimits：每段每键的显式配置都生效（配置层优先于数据默认值）', () => {
  const defaults = runtimeLimits.defaults();
  const config = {
    http: { ...defaults.http, maxConnections: 8 },
    preview: { ...defaults.preview, maxConnections: 8 },
    tools: { ...defaults.tools, shellConcurrency: 2 },
    browser: { ...defaults.browser, idleCloseMs: 2_000 },
    lsp: { ...defaults.lsp, requestTimeoutMs: 500 },
    media: { ...defaults.media, processConcurrency: 2 },
    maintenance: { ...defaults.maintenance, keepNewest: 2 },
  };
  const resolved = runtimeLimits.resolve(config, {});
  assert.equal(resolved.http.maxConnections, 8);
  assert.equal(resolved.preview.maxConnections, 8);
  assert.equal(resolved.tools.shellConcurrency, 2);
  assert.equal(resolved.browser.idleCloseMs, 2_000);
  assert.equal(resolved.lsp.requestTimeoutMs, 500);
  assert.equal(resolved.media.processConcurrency, 2);
  assert.equal(resolved.maintenance.keepNewest, 2);
});
