/** 不纯静态服务机检契约：未登记 I/O/可变字段红灯、静态箭头函数不误报、清单理由必填、待清理条目提示。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

import { GateScriptLoader } from '../unit/gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface CheckResult {
  readonly ok: boolean;
  readonly unknownIoClasses: readonly string[];
  readonly unknownMutableFields: readonly string[];
  readonly malformedEntries: readonly string[];
  readonly staleEntries: readonly string[];
  readonly checkedIoClasses: number;
  readonly checkedMutableFields: number;
}

interface CheckLike {
  readonly ALLOWLIST_PATH: string;
  collect(root: string): {
    readonly ioClasses: readonly { file: string; className: string }[];
    readonly mutableFields: readonly { file: string; className: string; field: string }[];
  };
  loadAllowlist(root: string): { malformed: readonly string[] };
  check(root: string): CheckResult;
}

const load = async (): Promise<CheckLike> => {
  const module = await GateScriptLoader.load<{ ImpureStaticCheck: CheckLike }>(
    REPO,
    'scripts/impureStaticCheck.ts',
  );
  return module.ImpureStaticCheck;
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 建一个最小仓库夹具：allowlist + 可选源文件。 */
const fixture = (opts: {
  readonly allowlist: Record<string, unknown>;
  readonly files: Readonly<Record<string, string>>;
}): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impure-'));
  roots.push(root);
  mkdirSync(join(root, 'defaults'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'defaults', 'impure-static-allowlist.json'), JSON.stringify(opts.allowlist));
  for (const [rel, text] of Object.entries(opts.files)) {
    const target = join(root, 'src', rel);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, text);
  }
  return root;
};

const emptyAllowlist = {
  version: 1,
  ioPrefixes: [],
  ioFiles: [],
  mutableFields: [],
};

test('真实仓库：全部候选已登记，机检绿灯', async () => {
  const check = await load();
  const result = check.check(REPO);
  assert.equal(result.ok, true, `真实仓库应绿灯，实际未登记：${JSON.stringify({
    io: result.unknownIoClasses,
    fields: result.unknownMutableFields,
    malformed: result.malformedEntries,
  })}`);
  assert.ok(result.checkedIoClasses >= 50, `I/O 静态类应被实质扫描到，实际 ${result.checkedIoClasses}`);
  assert.ok(result.checkedMutableFields >= 10, `可变静态字段应被实质扫描到，实际 ${result.checkedMutableFields}`);
  // 全量 verify 下 1082 workers 并发，AST 全仓扫描需更长窗口（单跑约 4s，并发争用可超 30s）。
}, 120_000);

test('未登记的 I/O 静态类红灯', async () => {
  const check = await load();
  const root = fixture({
    allowlist: emptyAllowlist,
    files: {
      'sneaky.ts': [
        "import { readFileSync } from 'node:fs';",
        'export class SneakyIo {',
        '  public static read(p: string): string { return readFileSync(p, "utf8"); }',
        '}',
        '',
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.equal(result.unknownIoClasses.length, 1);
  assert.match(result.unknownIoClasses[0] ?? '', /SneakyIo/);
  assert.equal(result.unknownMutableFields.length, 0);
  // 补登记后转绿。
  const allowlist = {
    ...emptyAllowlist,
    ioFiles: [{ path: 'src/sneaky.ts', reason: '测试夹具', owner: 'test' }],
  };
  writeFileSync(join(root, 'defaults', 'impure-static-allowlist.json'), JSON.stringify(allowlist));
  assert.equal(check.check(root).ok, true);
});

test('未登记的可变静态字段红灯', async () => {
  const check = await load();
  const root = fixture({
    allowlist: emptyAllowlist,
    files: {
      'state.ts': [
        'export class HiddenState {',
        '  private static cache: string | undefined;',
        '  public static get(): string | undefined { return HiddenState.cache; }',
        '}',
        '',
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.equal(result.unknownMutableFields.length, 1);
  assert.match(result.unknownMutableFields[0] ?? '', /HiddenState\.cache/);
  // readonly 字段不算可变状态。
  writeFileSync(
    join(root, 'src', 'state.ts'),
    'export class HiddenState { private static readonly cache = "x"; public static get(): string { return HiddenState.cache; } }\n',
  );
  assert.equal(check.check(root).ok, true);
});

test('静态箭头函数属性是方法，不误报为可变字段', async () => {
  const check = await load();
  const root = fixture({
    allowlist: emptyAllowlist,
    files: {
      'factory.ts': [
        'export class PureFactory {',
        '  public static make = (x: number): number => x * 2;',
        '  public static readonly ttl = 5;',
        '}',
        '',
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.checkedMutableFields, 0, '静态箭头函数与 readonly 都不应计入可变字段');
  assert.equal(result.ok, true);
});

test('import type 的 I/O 不算运行时依赖，不误报', async () => {
  const check = await load();
  const root = fixture({
    allowlist: emptyAllowlist,
    files: {
      'typeonly.ts': [
        "import type { Stats } from 'node:fs';",
        'export class TypeOnly {',
        '  public static of(s: Stats): number { return s.size; }',
        '}',
        '',
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.checkedIoClasses, 0);
  assert.equal(result.ok, true);
});

test('allowlist 条目缺 reason/owner 红灯（杜绝静默放行）', async () => {
  const check = await load();
  const root = fixture({
    allowlist: {
      version: 1,
      ioPrefixes: [{ path: 'src/', reason: '', owner: '' }],
      ioFiles: [],
      mutableFields: [],
    },
    files: {},
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.ok(result.malformedEntries.length >= 2, '空 reason 与空 owner 都要报');
});

test('缺失 allowlist 文件 fail-closed', async () => {
  const check = await load();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impure-nolist-'));
  roots.push(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  assert.throws(() => check.loadAllowlist(root), /impure-static-allowlist\.json/);
});

test('过时条目只提示不红灯，不阻碍合并', async () => {
  const check = await load();
  const root = fixture({
    allowlist: {
      ...emptyAllowlist,
      ioFiles: [{ path: 'src/removed.ts', reason: '历史登记', owner: 'test' }],
    },
    files: {},
  });
  const result = check.check(root);
  assert.equal(result.ok, true, '过时条目不应让门禁红');
  assert.ok(result.staleEntries.some((entry) => entry.includes('removed.ts')));
});
