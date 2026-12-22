/** 不纯静态服务机检契约。例外仅适用于登记的文件、类和字段。 */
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
  readonly unknownIoMembers: readonly string[];
  readonly checkedIoMembers: number;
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
  loadAllowlist(root: string): {
    allowlist?: { ioClasses: readonly unknown[]; ioMembers: readonly { members: readonly string[] }[]; mutableFields: readonly unknown[] };
    malformed: readonly string[];
  };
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
  version: 2,
  ioClasses: [],
  mutableFields: [],
};

const reviewedClass = {
  file: 'src/sneaky.ts',
  class: 'SneakyIo',
  reason: '读取测试文件',
  owner: 'test',
  removeWhen: '改由实例读取文件',
};

test('真实仓库：全部候选已登记，机检绿灯', async () => {
  const check = await load();
  const result = check.check(REPO);
  assert.equal(result.ok, true, `真实仓库应绿灯，实际未登记：${JSON.stringify({
    io: result.unknownIoClasses,
    members: result.unknownIoMembers,
    fields: result.unknownMutableFields,
    malformed: result.malformedEntries,
  })}`);
  // 真实清单随迁移缩小。未登记项、漏扫、重复登记和过时例外都应在仓库契约中暴露。
  const { allowlist } = check.loadAllowlist(REPO);
  assert.ok(allowlist);
  assert.deepEqual(result.staleEntries, []);
  assert.equal(result.checkedIoClasses, allowlist.ioClasses.length);
  assert.equal(result.checkedIoMembers, allowlist.ioMembers.flatMap((item) => item.members).length);
  assert.equal(result.checkedMutableFields, allowlist.mutableFields.length);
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
    ioClasses: [reviewedClass],
  };
  writeFileSync(join(root, 'defaults', 'impure-static-allowlist.json'), JSON.stringify(allowlist));
  assert.equal(check.check(root).ok, true);
});

test('旧目录豁免不能放行同目录的新增类', async () => {
  const check = await load();
  const root = fixture({
    allowlist: {
      version: 1,
      ioPrefixes: [{ path: 'src/adapters/', reason: '平台探测', owner: 'adapters' }],
      ioFiles: [],
      mutableFields: [],
    },
    files: {
      'adapters/new.ts': [
        "import { existsSync } from 'node:fs';",
        "export class NewProbe { public static run() { return existsSync('.'); } }",
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.ok(result.malformedEntries.length > 0);
});

test('例外只匹配原文件中的原类，不能覆盖同文件的另一类或另一文件中的同名类', async () => {
  const check = await load();
  const original = [
    "import { existsSync } from 'node:fs';",
    "export class SneakyIo { public static run() { return existsSync('.'); } }",
  ].join('\n');
  const root = fixture({
    allowlist: { ...emptyAllowlist, ioClasses: [reviewedClass] },
    files: {
      'sneaky.ts': original + "\nexport class Extra { public static probe = () => existsSync('.'); }",
      'moved.ts': original,
    },
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.equal(result.checkedIoClasses, 3);
  assert.equal(result.unknownIoClasses.length, 2);
  assert.ok(result.unknownIoClasses.some((line) => line.includes('sneaky.ts') && line.includes('Extra')));
  assert.ok(result.unknownIoClasses.some((line) => line.includes('moved.ts') && line.includes('SneakyIo')));
  assert.deepEqual(result.staleEntries, []);
});

test('类改名后旧条目过时，原文件内的新名称仍需独立复核', async () => {
  const check = await load();
  const root = fixture({
    allowlist: { ...emptyAllowlist, ioClasses: [reviewedClass] },
    files: {
      'sneaky.ts': [
        "import { existsSync } from 'node:fs';",
        "export class Renamed { public static check() { return existsSync('.'); } }",
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.match(result.staleEntries[0] ?? '', /SneakyIo/);
  assert.match(result.unknownIoClasses[0] ?? '', /Renamed/);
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

test('例外缺少理由、责任方或移除条件时逐项报错', async () => {
  const check = await load();
  const root = fixture({
    allowlist: {
      ...emptyAllowlist,
      ioClasses: [{ ...reviewedClass, reason: ' ', owner: '' }],
      mutableFields: [{ ...reviewedClass, field: 'cache', removeWhen: '' }],
    },
    files: {},
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.ok(result.malformedEntries.some((line) => line.includes('ioClasses.0.reason')));
  assert.ok(result.malformedEntries.some((line) => line.includes('ioClasses.0.owner')));
  assert.ok(result.malformedEntries.some((line) => line.includes('mutableFields.0.removeWhen')));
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
      ioClasses: [{ ...reviewedClass, file: 'src/removed.ts' }],
    },
    files: {},
  });
  const result = check.check(root);
  assert.equal(result.ok, true, '过时条目不应让门禁红');
  assert.ok(result.staleEntries.some((entry) => entry.includes('removed.ts')));
});

test('混合类逐个匹配导入别名、命名空间、箭头属性、访问器及动态加载，登记不能覆盖新成员', async () => {
  const check = await load();
  const root = fixture({
    allowlist: { ...emptyAllowlist, ioMembers: [{ ...reviewedClass, members: ['load', 'removed'] }] },
    files: {
      'sneaky.ts': [
        "import { readFileSync as read } from 'node:fs';",
        "import * as files from 'node:fs/promises';",
        'export class SneakyIo {',
        '  public live(): void {}',
        '  public static load() { return read("input"); }',
        '  public static readonly extra = () => files.readFile("input");',
        '  public static get reader() { return read; }',
        '  public static async connect() { return import("node:net"); }',
        '}',
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.ok, false);
  assert.equal(result.checkedIoMembers, 4);
  assert.deepEqual(result.unknownIoMembers.map((entry) => entry.split('.').at(-1)), ['extra', 'reader', 'connect']);
  assert.deepEqual(result.staleEntries, ['ioMember[src/sneaky.ts#SneakyIo.removed]']);
});

test('混合类的实例读取、类型、同名注入参数和纯 IP 地址解析不算静态 I/O', async () => {
  const check = await load();
  const root = fixture({
    allowlist: emptyAllowlist,
    files: {
      'pure.ts': [
        "import { readFileSync as read } from 'node:fs';",
        "import { isIP as parse } from 'node:net';",
        'export class Split {',
        '  public load() { return read("input"); }',
        '  public static build(read: () => string) { return read(); }',
        '  public static parse(ip: string) { return parse(ip); }',
        '  public static check(input: typeof read) { return { input }; }',
        '}',
      ].join('\n'),
    },
  });
  const result = check.check(root);
  assert.equal(result.ok, true);
  assert.equal(result.checkedIoMembers, 0);
});
