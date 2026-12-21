/**
 * `CorpusWalker.walk` ≡ `CorpusWalker.walkAsync` 的逐位等价判据（2026-11-08 审计 P2）。
 *
 * 背景：两条递归驱动（同步 / 可让出）曾各自手写同一套闸门——忽略清单、符号链接跳过、
 * `isFile` / 源码类型过滤、单文件字节上限、`remaining` / `bytesLeft` 记账与截断置位。
 * 模块注释承诺「两者产物逐位相同」，却只有一条单点用例（`nativeTokenAndYield.test.ts`）。
 * 收敛到 `CorpusWalkGate` 后，本文件用**真实临时目录树**（含符号链接、忽略目录、超大文件）
 * 对 `chunkEntries × limits` 做表驱动对拍，并逐项核对 `truncated` / `skippedLargeFiles` /
 * `totalBytes`——闸门只要在两路之间漂移一格，对应行立即变红。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'vitest';

import { ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { CorpusWalker, type WalkLimits, type WalkOutcome } from '../../src/kernel/context/corpusWalker.ts';

/** 文件内容（字节数刻意可数，供 totalBytes 断言）。 */
const FILES: Readonly<Record<string, string>> = {
  'a.ts': 'export const a = 1;\n', // 20 B
  'b.js': 'export const b = 2;\n', // 20 B
  'c.py': 'value = 3\n', // 10 B
  'd.md': 'ignore me\n', // 10 B（源码类型之外，永不纳入）
  'large.ts': 'x'.repeat(400), // 400 B（超过小上限时被计为 skippedLarge）
  'nested/e.ts': 'export const e = 4;\n', // 20 B
  'nested/deep/f.ts': 'export const f = 5;\n', // 20 B
  'node_modules/ignored.ts': 'export const noise = 1;\n',
  '.git/ignored.ts': 'export const noise = 2;\n',
};

/** 默认上限下的期望产物（顺序 = 目录项排序 + 深度优先；`nested/deep` 先于 `nested/e.ts`）。 */
const DEFAULT_FILES: readonly string[] = [
  'a.ts',
  'b.js',
  'c.py',
  'large.ts',
  'nested/deep/f.ts',
  'nested/e.ts',
];

/** 默认上限下的总字节（20+20+10+400+20+20）。 */
const DEFAULT_TOTAL_BYTES = 490;

/** 建树结果：根目录 + 符号链接是否真的创建成功（Windows 无权限时会失败）。 */
interface Fixture {
  readonly root: string;
  readonly dirLinkCreated: boolean;
  readonly fileLinkCreated: boolean;
}

/**
 * 在临时目录建一棵固定语料树（符号链接建不出来时如实降级，只跳过链接相关断言）。
 * @returns 根目录与链接创建结果。
 */
const buildTree = (): Fixture => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-walk-equiv-'));
  for (const [rel, text] of Object.entries(FILES)) {
    const absolute = join(root, rel);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, text, 'utf8');
  }
  let dirLinkCreated = false;
  let fileLinkCreated = false;
  try {
    symlinkSync(join(root, 'nested'), join(root, 'z-link-dir'), process.platform === 'win32' ? 'junction' : 'dir');
    dirLinkCreated = true;
  } catch {
    // Windows 非管理员且非 junction：链接建不出来，跳过链接断言（产物等价仍成立）。
  }
  try {
    symlinkSync(join(root, 'a.ts'), join(root, 'z-link-file.ts'), 'file');
    fileLinkCreated = true;
  } catch {
    // 同上。
  }
  return { root, dirLinkCreated, fileLinkCreated };
};

/** 对拍结果对：同步与可让出两路的产物。 */
interface WalkPair {
  readonly syncFiles: readonly string[];
  readonly asyncFiles: readonly string[];
  readonly syncOutcome: WalkOutcome;
  readonly asyncOutcome: WalkOutcome;
}

/**
 * 跑一次同步 + 一次可让出遍历。
 * @param root 遍历根。
 * @param limits 上限旋钮。
 * @param chunkEntries 让出粒度。
 * @returns 两路产物。
 */
const walkBoth = async (
  root: string,
  limits: WalkLimits,
  chunkEntries: number,
): Promise<WalkPair> => {
  const walker = new CorpusWalker();
  const syncFiles: string[] = [];
  const syncOutcome = walker.walk({ root, absRoot: root, out: syncFiles }, limits);
  const asyncFiles: string[] = [];
  const asyncOutcome = await walker.walkAsync({ root, absRoot: root, out: asyncFiles }, limits, chunkEntries);
  return { syncFiles, asyncFiles, syncOutcome, asyncOutcome };
};

/** 表驱动对拍用的上限旋钮（覆盖「不截断 / 文件数截断 / 字节截断 / 大文件跳过 / 全跳过」）。 */
const LIMIT_CASES: readonly { readonly name: string; readonly limits: WalkLimits }[] = [
  { name: '默认上限', limits: {} },
  { name: '文件数上限 0（首个文件即截断）', limits: { maxFiles: 0 } },
  { name: '文件数上限 2', limits: { maxFiles: 2 } },
  { name: '文件数上限 5', limits: { maxFiles: 5 } },
  { name: '总字节 0（首个文件即截断）', limits: { maxTotalBytes: 0 } },
  { name: '总字节 30（第二个文件越界）', limits: { maxTotalBytes: 30 } },
  { name: '总字节 490（恰好放满）', limits: { maxTotalBytes: DEFAULT_TOTAL_BYTES } },
  { name: '单文件 100 B（large.ts 被跳过）', limits: { maxFileBytes: 100 } },
  { name: '单文件 0 B（全部跳过、无一截断）', limits: { maxFileBytes: 0 } },
  { name: '组合：3 文件 + 45 B + 100 B 单文件', limits: { maxFiles: 3, maxTotalBytes: 45, maxFileBytes: 100 } },
];

/** 让出粒度（0 命中的是 `Math.max(1, chunkEntries)` 的兜底分支）。 */
const CHUNK_CASES: readonly number[] = [0, 1, 2, 3, 7, 256, 10_000];

describe('CorpusWalker 同步 ≡ 可让出（2026-11-08 审计 P2 抽 CorpusWalkGate）', () => {
  test('两个遍历器的文件来源和让出计数互不影响，跨目录累计让出', async () => {
    const root = join(tmpdir(), 'virtual-corpus');
    const files = {
      statSync: () => ({ isDirectory: () => true }),
      readdirSync: (path: string) => path === root ? Object.freeze(['z.ts', 'inner']) : ['a.ts'],
      lstatSync: (path: string) => ({
        isSymbolicLink: () => false,
        isDirectory: () => path === join(root, 'inner'),
        isFile: () => path.endsWith('.ts'),
        size: 7,
      }),
    };
    const yields: string[] = [];
    const left = new CorpusWalker(files, async () => { yields.push('left'); });
    const right = new CorpusWalker(
      { ...files, readdirSync: () => ['other.ts'] },
      async () => { yields.push('right'); },
    );
    const a: string[] = [];
    const b: string[] = [];
    const [one, two] = await Promise.all([
      left.walkAsync({ root, absRoot: root, out: a }, {}, 2),
      right.walkAsync({ root, absRoot: root, out: b }, {}, 2),
    ]);
    assert.deepEqual(a, ['inner/a.ts', 'z.ts']);
    assert.deepEqual(b, ['other.ts']);
    assert.equal(one.totalBytes, 14);
    assert.equal(two.totalBytes, 7);
    assert.deepEqual(yields, ['left']);
    const sync: string[] = [];
    assert.deepEqual(left.walk({ root, absRoot: root, out: sync }), one);
    assert.deepEqual(sync, a);
  });

  test('并发遍历独立记账，子目录相对基准不变，结果追加到调用方已有列表', async () => {
    const { root } = buildTree();
    try {
      const nested = join(root, 'nested');
      const walker = new CorpusWalker();
      const limited = ['prior.ts'];
      const complete: string[] = [];
      const [first, second] = await Promise.all([
        walker.walkAsync({ root: nested, absRoot: root, out: limited }, { maxFiles: 1 }, 1),
        walker.walkAsync({ root: nested, absRoot: nested, out: complete }, {}, 1),
      ]);
      assert.deepEqual(limited, ['prior.ts', 'nested/deep/f.ts']);
      assert.deepEqual(first, { truncated: true, skippedLargeFiles: 0, totalBytes: 20 });
      assert.deepEqual(complete, ['deep/f.ts', 'e.ts']);
      assert.deepEqual(second, { truncated: false, skippedLargeFiles: 0, totalBytes: 40 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('两种遍历均区分根不存在和根为文件，失败时保留已有结果', async () => {
    const { root } = buildTree();
    try {
      const out = ['prior.ts'];
      const walker = new CorpusWalker();
      for (const [name, code] of [['absent', ErrorCode.INTERNAL_ERROR], ['a.ts', ErrorCode.NOT_FOUND]] as const) {
        const target = { root: join(root, name), absRoot: root, out };
        assert.throws(() => walker.walk(target), { code });
        await assert.rejects(walker.walkAsync(target), { code });
        assert.deepEqual(out, ['prior.ts']);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('表驱动：chunkEntries × limits 下两路文件表与结果逐位相同', async () => {
    const fixture = buildTree();
    try {
      for (const limitCase of LIMIT_CASES) {
        for (const chunk of CHUNK_CASES) {
          const pair = await walkBoth(fixture.root, limitCase.limits, chunk);
          assert.deepEqual(
            pair.asyncFiles,
            pair.syncFiles,
            `[${limitCase.name} / chunk=${String(chunk)}] 文件表必须逐位相同`,
          );
          assert.deepEqual(
            pair.asyncOutcome,
            pair.syncOutcome,
            `[${limitCase.name} / chunk=${String(chunk)}] truncated/skippedLargeFiles/totalBytes 必须相同`,
          );
        }
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('默认上限：忽略清单、源码类型、符号链接、字节记账逐项可核', async () => {
    const fixture = buildTree();
    try {
      const { syncFiles, syncOutcome } = await walkBoth(fixture.root, {}, 1);
      assert.deepEqual(syncFiles, DEFAULT_FILES);
      assert.equal(syncOutcome.totalBytes, DEFAULT_TOTAL_BYTES);
      assert.equal(syncOutcome.truncated, false);
      assert.equal(syncOutcome.skippedLargeFiles, 0);
      assert.ok(!syncFiles.some((rel) => rel.includes('node_modules')), 'node_modules 必须被忽略');
      assert.ok(!syncFiles.some((rel) => rel.includes('.git')), '.git 必须被忽略');
      assert.ok(!syncFiles.includes('d.md'), '非源码类型不得纳入');
      if (fixture.dirLinkCreated) {
        assert.ok(
          !syncFiles.some((rel) => rel.startsWith('z-link-dir')),
          '目录符号链接不得跟随（否则环/越界不可复现）',
        );
      }
      if (fixture.fileLinkCreated) {
        assert.ok(
          !syncFiles.some((rel) => rel.includes('z-link-file')),
          '文件符号链接不得纳入',
        );
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('文件数上限：达到上限即截断（不再继续枚举后续目录枝）', async () => {
    const fixture = buildTree();
    try {
      const { syncFiles, syncOutcome } = await walkBoth(fixture.root, { maxFiles: 2 }, 1);
      assert.deepEqual(syncFiles, ['a.ts', 'b.js']);
      assert.deepEqual(syncOutcome, {
        truncated: true,
        skippedLargeFiles: 0,
        totalBytes: 40,
      });
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('总字节上限：越过预算的文件触发截断（不纳入、不扣预算）', async () => {
    const fixture = buildTree();
    try {
      const { syncFiles, syncOutcome } = await walkBoth(fixture.root, { maxTotalBytes: 15 }, 1);
      assert.deepEqual(syncFiles, []);
      assert.deepEqual(syncOutcome, { truncated: true, skippedLargeFiles: 0, totalBytes: 0 });
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('单文件字节上限：超大文件计入 skippedLargeFiles 且不触发截断', async () => {
    const fixture = buildTree();
    try {
      const { syncFiles, syncOutcome } = await walkBoth(fixture.root, { maxFileBytes: 100 }, 1);
      assert.ok(!syncFiles.includes('large.ts'), '超过单文件上限的文件不得纳入');
      assert.deepEqual(syncFiles, ['a.ts', 'b.js', 'c.py', 'nested/deep/f.ts', 'nested/e.ts']);
      assert.deepEqual(syncOutcome, {
        truncated: false,
        skippedLargeFiles: 1,
        totalBytes: 90,
      });
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
