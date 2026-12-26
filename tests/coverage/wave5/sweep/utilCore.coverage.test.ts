/**
 * wave5 sweep：`util/` 四个无状态工具（glob / 背包 / unified diff / IP 分类）与
 * `builtinDefaults` 的 fail-closed 读取。
 *
 * 全部纯内存 + 临时目录（`attestkern-cov-t-` 前缀），不触网、不启子进程。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { BuiltinDefaults, builtinDefaults } from '../../../../src/kernel/util/builtinDefaults.ts';
import { BudgetedKnapsack } from '../../../../src/foundation/budgetedKnapsack.ts';
import { GlobMatcher } from '../../../../src/kernel/adapters/tool/fs/globMatcher.ts';
import { IpAddress } from '../../../../src/foundation/ipAddress.ts';
import { DEFAULT_CONTEXT_LINES, UnifiedDiff } from '../../../../src/foundation/unifiedDiff.ts';

/** 临时目录夹具：前缀固定 `attestkern-cov-t-`，用例结束统一删除。 */
class TempDir {
  public readonly path: string;

  private constructor(path: string) {
    this.path = path;
  }

  public static create(): TempDir {
    return new TempDir(mkdtempSync(join(tmpdir(), 'attestkern-cov-t-')));
  }

  public file(name: string, content: string): string {
    const file = join(this.path, name);
    writeFileSync(file, content, 'utf8');
    return file;
  }

  public dir(name: string): string {
    const dir = join(this.path, name);
    mkdirSync(dir);
    return dir;
  }

  public dispose(): void {
    if (existsSync(this.path)) {
      rmSync(this.path, { recursive: true, force: true });
    }
  }
}

const CIDRS: readonly (readonly [string, number])[] = [
  ['10.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['192.168.0.0', 16],
  ['0.0.0.0', 0],
];

test('glob：基名匹配（不含 / 的模式命中任意深度），反斜杠与 ./ 归一', () => {
  assert.equal(GlobMatcher.matches('*.ts', 'src/kernel/a.ts'), true);
  assert.equal(GlobMatcher.matches('*.ts', 'C:\\ws\\src\\kernel\\a.ts'), true);
  assert.equal(GlobMatcher.matches('*.ts', 'src/kernel/a.js'), false);
  assert.equal(GlobMatcher.matches('./src/*.ts', 'src/a.ts'), true);
  assert.equal(GlobMatcher.matches('src/*.ts', 'other/src/a.ts'), false);
  const matcher = new GlobMatcher('*.md');
  assert.equal(matcher.test('README.md'), true);
  assert.equal(matcher.test('docs/README.md'), true);
  assert.equal(matcher.test('docs/README'), false);
});

test('glob：* / ** / **/ / ? 语义', () => {
  assert.equal(GlobMatcher.matches('src/**/*.ts', 'src/a.ts'), true);
  assert.equal(GlobMatcher.matches('src/**/*.ts', 'src/x/y/a.ts'), true);
  assert.equal(GlobMatcher.matches('src/**', 'src/x/y'), true);
  assert.equal(GlobMatcher.matches('src/*/*.ts', 'src/x/a.ts'), true);
  assert.equal(GlobMatcher.matches('src/*/*.ts', 'src/x/y/a.ts'), false);
  assert.equal(GlobMatcher.matches('a?.ts', 'ab.ts'), true);
  assert.equal(GlobMatcher.matches('a?.ts', 'a/b.ts'), false);
  assert.equal(GlobMatcher.matches('a?.ts', 'a.ts'), false);
});

test('glob：{a,b} 交替（含嵌套与未闭合按字面量）', () => {
  assert.equal(GlobMatcher.matches('*.{js,ts}', 'x.ts'), true);
  assert.equal(GlobMatcher.matches('*.{js,ts}', 'x.js'), true);
  assert.equal(GlobMatcher.matches('*.{js,ts}', 'x.jsx'), false);
  assert.equal(GlobMatcher.matches('a{b,c}d', 'abd'), true);
  assert.equal(GlobMatcher.matches('a{b,c}d', 'acd'), true);
  assert.equal(GlobMatcher.matches('a{b}c', 'abc'), true);
  assert.equal(GlobMatcher.matches('a{b,c}d', 'abcd'), false);
  assert.equal(GlobMatcher.matches('a{b', 'a{b'), true);
});

test('glob：字符集（区间 / 取反 ! ^ / 未闭合 / 空集 / 转义）', () => {
  assert.equal(GlobMatcher.matches('[abc].ts', 'a.ts'), true);
  assert.equal(GlobMatcher.matches('[a-c].ts', 'b.ts'), true);
  assert.equal(GlobMatcher.matches('[!a].ts', 'b.ts'), true);
  assert.equal(GlobMatcher.matches('[!a].ts', 'a.ts'), false);
  assert.equal(GlobMatcher.matches('[^a].ts', 'c.ts'), true);
  assert.equal(GlobMatcher.matches('[].ts', '[].ts'), true);
  assert.equal(GlobMatcher.matches('[abc.ts', '[abc.ts'), true);
  assert.equal(GlobMatcher.matches('a.b', 'a.b'), true);
  assert.equal(GlobMatcher.matches('a.b', 'axb'), false);
  assert.equal(GlobMatcher.matches('a+b(c)', 'a+b(c)'), true);
  assert.equal(GlobMatcher.matches('a\\b', 'a/b'), true);
});

test('knapsack：DP 取精确最优，下标升序', () => {
  const items = [
    { id: 'a', weight: 2, value: 3 },
    { id: 'b', weight: 3, value: 4 },
    { id: 'c', weight: 4, value: 5 },
    { id: 'd', weight: 5, value: 8 },
  ];
  const picked = BudgetedKnapsack.select(items, 5);
  assert.deepEqual(picked, { indices: [3], value: 8, weight: 5 });
});

test('knapsack：容量为 0 / 无价值项时的空选择', () => {
  assert.deepEqual(BudgetedKnapsack.select([], 10), { indices: [], value: 0, weight: 0 });
  assert.deepEqual(
    BudgetedKnapsack.select([{ id: 'x', weight: 1, value: 1 }], 0),
    { indices: [], value: 0, weight: 0 },
  );
});

test('knapsack：atLeastOne 在装不下时保留价值最高项', () => {
  const items = [
    { id: 'heavy', weight: 9, value: 2 },
    { id: 'gold', weight: 99, value: 10 },
  ];
  assert.deepEqual(
    BudgetedKnapsack.select(items, 3, true),
    { indices: [1], value: 10, weight: 99 },
  );
  assert.deepEqual(BudgetedKnapsack.select(items, 3, false), {
    indices: [],
    value: 0,
    weight: 0,
  });
});

test('knapsack：非有限价值被排除；DP 选中 0 价值项时的 atLeastOne 回填', () => {
  const finite = [
    { id: 'nan', weight: 1, value: Number.NaN },
    { id: 'inf', weight: 1, value: Number.POSITIVE_INFINITY },
    { id: 'zero', weight: 1, value: 0 },
  ];
  assert.deepEqual(BudgetedKnapsack.select(finite, 1), { indices: [], value: 0, weight: 0 });
  assert.deepEqual(BudgetedKnapsack.select(finite, 1, true), {
    indices: [2],
    value: 0,
    weight: 1,
  });
});

test('knapsack：规模超限走贪心（价值密度优先），并返回升序下标', () => {
  const items = Array.from({ length: 700 }, (_, i) => ({
    id: `i${i}`,
    weight: 1,
    value: i % 5,
  }));
  const capacity = 9_000;
  assert.ok(items.length * (capacity + 1) > 5_000_000);
  const picked = BudgetedKnapsack.select(items, capacity);
  assert.ok(picked.indices.length > 0);
  assert.equal(picked.weight, picked.indices.length);
  assert.deepEqual(
    [...picked.indices].sort((a, b) => a - b),
    picked.indices,
  );
});

test('unified diff：行级操作序列与整体替换退化', () => {
  const diff = new UnifiedDiff();
  assert.deepEqual(diff.diffLines(['a', 'b', 'c'], ['a', 'x', 'c']), [
    { kind: 'equal', text: 'a' },
    { kind: 'delete', text: 'b' },
    { kind: 'insert', text: 'x' },
    { kind: 'equal', text: 'c' },
  ]);
  assert.deepEqual(diff.splitLines(''), []);
  assert.deepEqual(diff.splitLines('a\nb'), ['a', 'b']);

  const before = Array.from({ length: 1_500 }, (_, i) => `old-${i}`);
  const after = Array.from({ length: 1_500 }, (_, i) => `new-${i}`);
  const ops = diff.diffLines(before, after);
  assert.equal(ops.length, 3_000);
  assert.ok(ops.every((op) => op.kind === 'delete' || op.kind === 'insert'));
});

test('unified diff：hunk 合并 / 拆分 / 行号统计 / 渲染', () => {
  const diff = new UnifiedDiff();
  const ops = diff.diffLines(['a', 'b', 'c', 'd', 'e'], ['a', 'B', 'c', 'd', 'E']);
  const hunks = diff.hunksOf(ops, 0);
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks[0], {
    beforeStart: 2,
    beforeCount: 1,
    afterStart: 2,
    afterCount: 1,
    ops: [
      { kind: 'delete', text: 'b' },
      { kind: 'insert', text: 'B' },
    ],
  });
  assert.equal(hunks[1]?.beforeStart, 5);
  assert.equal(hunks[1]?.beforeCount, 1);
  assert.equal(hunks[1]?.afterStart, 5);
  assert.equal(DEFAULT_CONTEXT_LINES, 3);

  const merged = diff.hunksOf(ops, 3);
  assert.equal(merged.length, 1);
  const text = diff.renderUnifiedDiff('file.txt', 'a\nb\nc', 'a\nB\nc');
  assert.match(text, /^--- a\/file\.txt\n\+\+\+ b\/file\.txt/u);
  assert.match(text, /@@ -1,3 \+1,3 @@/u);
  assert.match(text, /-b\n\+B/u);
  assert.equal(diff.renderUnifiedDiff('same.txt', 'a\nb', 'a\nb'), '');
});

test('ip：IPv4 解析拒绝非四点 / 非数字 / 前导零 / 越界', () => {
  assert.equal(IpAddress.ipv4ToInt('10.0.0.1'), 0x0a000001);
  assert.equal(IpAddress.ipv4ToInt('0.0.0.0'), 0);
  assert.equal(IpAddress.ipv4ToInt('255.255.255.255'), 0xffffffff);
  for (const bad of ['10.0.0', '10.0.0.1.2', 'a.0.0.1', '10.0.0.-1', '10.0.0.256', '010.0.0.1']) {
    assert.equal(IpAddress.ipv4ToInt(bad), null, bad);
  }
});

test('ip：私有网段表命中 / 不命中 / 非法基址跳过 / 非法 IP fail-closed', () => {
  assert.equal(IpAddress.isPrivateIpv4('10.1.2.3', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv4('127.0.0.1', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv4('169.254.169.254', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv4('192.168.1.1', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv4('8.8.8.8', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv4('8.8.8.8', [['10.0.0.0', 8]]), false);
  assert.equal(IpAddress.isPrivateIpv4('10.0.0.1', [['bad', 8], ['10.0.0.0', 8]]), true);
  assert.equal(IpAddress.isPrivateIpv4('not-ip', []), true);
});

test('ip：尾部点分 IPv4 展开（含前导零 / 越界原样返回）', () => {
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:169.254.169.254'), '::ffff:a9fe:a9fe');
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:10.0.0.1'), '::ffff:a00:1');
  assert.equal(IpAddress.expandTrailingIpv4('::1'), '::1');
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:0177.000.000.001'), '::ffff:0177.000.000.001');
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:999.0.0.1'), '::ffff:999.0.0.1');
});

test('ip：IPv6 分组解析（缩写 / zone / 非法）', () => {
  assert.deepEqual(IpAddress.parseIpv6Groups('::1'), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(IpAddress.parseIpv6Groups('fe80::1%eth0'), [0xfe80, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(IpAddress.parseIpv6Groups('1:2:3:4:5:6:7:8'), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(IpAddress.parseIpv6Groups('1:2:3:4:5:6:7'), null);
  assert.equal(IpAddress.parseIpv6Groups('1::2::3'), null);
  assert.equal(IpAddress.parseIpv6Groups('1:2:3:4:5:6:7:8:9'), null);
  assert.equal(IpAddress.parseIpv6Groups('gggg::1'), null);
  assert.equal(IpAddress.parseIpv6Groups('::1:2:3:4:5:6:7:8:9'), null);
});

test('ip：内嵌 IPv4 的四种形态与未内嵌', () => {
  assert.equal(IpAddress.embeddedIpv4('::ffff:10.0.0.1'), '10.0.0.1');
  assert.equal(IpAddress.embeddedIpv4('::10.0.0.1'), '10.0.0.1');
  assert.equal(IpAddress.embeddedIpv4('64:ff9b::192.168.1.1'), '192.168.1.1');
  assert.equal(IpAddress.embeddedIpv4('2002:0a00:0001::'), '10.0.0.1');
  assert.equal(IpAddress.embeddedIpv4('2001:db8::1'), null);
  assert.equal(IpAddress.embeddedIpv4('not-ip'), null);
});

test('ip：IPv6 私有判定（环回 / ULA / 链路本地 / 组播 / 内嵌 / 非法）', () => {
  assert.equal(IpAddress.isPrivateIpv6('::1', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv6('[::]', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv6('fc00::1', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv6('fd12::1', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv6('fe80::1', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv6('ff02::1', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv6('::ffff:169.254.169.254', CIDRS), true);
  assert.equal(IpAddress.isPrivateIpv6('64:ff9b::8.8.8.8', [['10.0.0.0', 8]]), false);
  assert.equal(IpAddress.isPrivateIpv6('2001:db8::1', CIDRS), false);
  assert.equal(IpAddress.isPrivateIpv6('garbage', CIDRS), true);
});

test('builtinDefaults：包根定位成功（package.json + defaults 同级）', () => {
  const temp = TempDir.create();
  try {
    temp.file('package.json', '{}');
    temp.dir('defaults');
    assert.equal(BuiltinDefaults.locatePackageRoot(join(temp.path, 'nested')), temp.path);
  } finally {
    temp.dispose();
  }
});

test('builtinDefaults：包根定位失败 fail-closed 抛错', () => {
  const temp = TempDir.create();
  try {
    temp.file('package.json', '{}');
    assert.throws(() => BuiltinDefaults.locatePackageRoot(temp.path), /包根/u);
  } finally {
    temp.dispose();
  }
});

test('builtinDefaults：json 读取 / 缓存 / 缺文件 / 不可读 / 非法 JSON', () => {
  const temp = TempDir.create();
  try {
    temp.file('ok.json', '{"a":1}');
    const loader = new BuiltinDefaults(temp.path);
    assert.deepEqual(loader.json('ok'), { a: 1 });
    temp.file('ok.json', '{"a":2}');
    assert.deepEqual(loader.json('ok'), { a: 1 });

    assert.throws(() => loader.json('missing'), /内建默认/u);
    temp.dir('broken.json');
    assert.throws(() => loader.json('broken'), /内建默认/u);
    temp.file('bad.json', '{');
    assert.throws(() => loader.json('bad'), /内建默认/u);
  } finally {
    temp.dispose();
  }
});

test('builtinDefaults：默认实例锚定仓库 defaults/ 并能读表', () => {
  const ssrf = builtinDefaults.json('ssrf') as { readonly metadataHosts?: readonly string[] };
  assert.ok(Array.isArray(ssrf.metadataHosts));
});
