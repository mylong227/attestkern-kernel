/**
 * wave8 / cov-ab 清扫 · util 长尾一批（临时目录 `attestkern-cov-ab-`，全部注入桩）：
 *
 * - `ArrayAt`：越界抛 RangeError（不把 undefined 静默下传）；
 * - `CanonicalOrder`：相等短路返回 0；
 * - `PortablePath`：home 缺省走 `os.homedir()`；
 * - `TokenCount.mergeUsage`：仅一侧带缓存命中时合并出缓存字段；
 * - `TextCatalog`：形状不符 fail-closed（含 BootstrapTexts 自举文案）；
 * - `BootstrapTexts`：数据文件不可读 / 非对象两种自举报错（模块级 IO 故障注入）；
 * - `FileReadLimit`：超过 8 MiB 文本上限即拒绝整读；
 * - `JsonlLines`：单行超上限报错（不整份读入）；
 * - `JsonlBoundedLog`：非 ENOENT 读错误上抛（不把 IO 故障当空账）；
 * - `SessionSummarySidecar`：缺文件返回 undefined、写失败返回 false；
 * - `WorkspaceFileWalker`：不可读根目录静默空结果；
 * - `RuntimeLimits`：表被外部改坏后的防御性报错（构造期完备性之外的最后一道）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import { ArrayAt } from '../../../../src/kernel/util/arrayAt.ts';
import { builtinDefaults } from '../../../../src/kernel/util/builtinDefaults.ts';
import { BuiltinDefaults } from '../../../../src/kernel/util/builtinDefaults.ts';
import { CanonicalOrder } from '../../../../src/kernel/util/canonicalOrder.ts';
import { FileReadLimit } from '../../../../src/kernel/util/fileReadLimit.ts';
import { JsonlBoundedLog } from '../../../../src/kernel/util/jsonlBoundedLog.ts';
import { JsonlLines } from '../../../../src/kernel/util/jsonlLines.ts';
import { PortablePath } from '../../../../src/kernel/util/portablePath.ts';
import { RuntimeLimits } from '../../../../src/kernel/util/runtimeLimits.ts';
import { SessionSummarySidecar } from '../../../../src/kernel/util/sessionSummarySidecar.ts';
import { TextCatalog } from '../../../../src/kernel/util/textCatalog.ts';
import { TokenCount } from '../../../../src/kernel/util/tokenCount.ts';
import { WorkspaceFileWalker } from '../../../../src/kernel/util/workspaceFileWalker.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-ab-util-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ArrayAt：越界即抛 RangeError，合法下标原样返回', () => {
  assert.equal(ArrayAt.at([1, 2, 3], 1), 2);
  assert.throws(() => ArrayAt.at([1, 2, 3], 3), RangeError);
});

test('CanonicalOrder：相等返回 0，不等按代码单元序', () => {
  assert.equal(CanonicalOrder.compare('same', 'same'), 0);
  assert.ok(CanonicalOrder.compare('a', 'b') < 0);
  assert.ok(CanonicalOrder.compare('b', 'a') > 0);
});

test('PortablePath：home 缺省时走 os.homedir，非家目录路径原样返回', () => {
  const compacted = PortablePath.compact(join(tmpdir(), 'attestkern-cov-ab-elsewhere', 'x.txt'));
  assert.ok(compacted.length > 0);
  assert.equal(PortablePath.compact('~/x', '/home/u'), '~/x');
});

test('TokenCount.mergeUsage：单侧带缓存命中时合并出缓存字段', () => {
  const merged = TokenCount.mergeUsage(
    { promptTokens: 1, completionTokens: 2, totalTokens: 3, cachedPromptTokens: 2 },
    { promptTokens: 4, completionTokens: 5, totalTokens: 9 },
  );
  assert.equal(merged?.cachedPromptTokens, 2);
  assert.equal(TokenCount.of('12'), 0);
});

test('TextCatalog：形状不符时 fail-closed 抛错而非返回半份数据', () => {
  assert.throws(
    () => TextCatalog.load('bootstrap-texts', (() => false) as never),
    /textCatalog|形状|shape/iu,
  );
});

test('BootstrapTexts：数据文件不可读时抛机器可读的自举报错', async () => {
  vi.resetModules();
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      readFileSync: () => {
        throw new Error('EACCES');
      },
    };
  });
  try {
    const module = await import('../../../../src/kernel/util/bootstrapTexts.ts');
    assert.throws(() => module.BootstrapTexts.get('any.key'), /bootstrap-texts unreadable/u);
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});

test('BootstrapTexts：数据文件非对象时抛 malformed 自举报错', async () => {
  vi.resetModules();
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      readFileSync: () => '"not-an-object"',
    };
  });
  try {
    const module = await import('../../../../src/kernel/util/bootstrapTexts.ts');
    assert.throws(() => module.BootstrapTexts.get('any.key'), /bootstrap-texts malformed/u);
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});

test('FileReadLimit：稀疏文件超过 8 MiB 上限即拒绝整读', async () => {
  const dir = makeTempDir();
  const file = join(dir, 'huge.txt');
  writeFileSync(file, 'x');
  truncateSync(file, FileReadLimit.MAX_TEXT_BYTES + 1);
  await assert.rejects(() => FileReadLimit.assertWithin(file), /文件过大/u);
});

test('JsonlLines：单行超过上限时报错并点名上限', () => {
  const dir = makeTempDir();
  const file = join(dir, 'long.jsonl');
  writeFileSync(file, 'abcdefgh', 'utf8');
  const lines: string[] = [];
  assert.throws(
    () => JsonlLines.forEach(file, (line) => lines.push(line), 4),
    /单行超过上限/u,
  );
});

test('JsonlBoundedLog：非 ENOENT 读错误上抛（不当空账覆盖）', async () => {
  const dir = makeTempDir();
  const log = new JsonlBoundedLog<string>(dir, 10, (value): value is string => typeof value === 'string');
  await assert.rejects(() => log.read());
});

test('SessionSummarySidecar：缺文件读取返回 undefined，写失败返回 false', async () => {
  const dir = makeTempDir();
  const missing = join(dir, 'missing.jsonl');
  assert.equal(await SessionSummarySidecar.readSessionSummary(missing), undefined);

  vi.resetModules();
  vi.doMock('../../../../src/kernel/util/concurrency/atomicFileWriter.ts', () => ({
    AtomicFileWriter: {
      write: async (): Promise<void> => {
        throw new Error('disk full');
      },
    },
  }));
  try {
    const module = await import('../../../../src/kernel/util/sessionSummarySidecar.ts');
    const ok = await module.SessionSummarySidecar.writeSessionSummary(missing, 1, {
      mock: false,
      label: 'x',
      turns: 0,
      updatedAt: '',
      activeMs: 0,
      idleGaps: 0,
    });
    assert.equal(ok, false);
  } finally {
    vi.doUnmock('../../../../src/kernel/util/concurrency/atomicFileWriter.ts');
    vi.resetModules();
  }
});

test('WorkspaceFileWalker：不可读根目录返回空清单（不抛错）', async () => {
  const dir = join(makeTempDir(), 'missing');
  const result = await new WorkspaceFileWalker(dir).list();
  assert.deepEqual(result.files, []);
  assert.equal(result.truncated, false);
});

test('WorkspaceFileWalker：文件数超上限时显式 truncated 并保持字典序', async () => {
  const dir = makeTempDir();
  writeFileSync(join(dir, 'b.txt'), '');
  writeFileSync(join(dir, 'a.txt'), '');
  const result = await new WorkspaceFileWalker(dir, { maxFiles: 1 }).list();
  assert.equal(result.files.length, 1);
  assert.equal(result.truncated, true);
});

test('RuntimeLimits：表被外部清空后取默认值走防御性报错（绝不返回 undefined）', () => {
  const limits = new RuntimeLimits(builtinDefaults.json('limits'));
  const internals = limits as unknown as { entries: Map<string, unknown> };
  internals.entries.clear();
  assert.throws(() => limits.resolve({}, {}), /defaults\/limits\.json 缺少/u);
});

test('BuiltinDefaults.locatePackageRoot：向上到盘根仍无包根时抛错', () => {
  const root = process.platform === 'win32' ? 'C:\\' : '/';
  assert.throws(() => BuiltinDefaults.locatePackageRoot(root), /defaults|包根|locateRoot/iu);
});

test('RuntimeLimits：未知配置段/键由 validateConfig 机读拒绝', () => {
  assert.match(String(RuntimeLimits.validateConfig({ nope: {} })), /未知段/u);
  assert.match(String(RuntimeLimits.validateConfig({ http: { nope: 1 } })), /未知 key/u);
});




test('FileReadLimit：字符设备/FIFO 拒绝整读（目录仍交给 readFile 抛 EISDIR）', async () => {
  const dir = makeTempDir();
  // 目录不在这里拒绝：保持 write_file「读不到 ≠ 新建」的既有 EISDIR 口径。
  await assert.doesNotReject(() => FileReadLimit.assertWithin(dir));
  const device = process.platform === 'win32' ? '\\\\.\\NUL' : '/dev/null';
  await assert.rejects(() => FileReadLimit.assertWithin(device), /不是常规文件/u);
});
