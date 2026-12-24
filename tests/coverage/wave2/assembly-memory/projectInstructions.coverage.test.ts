/**
 * 覆盖补测：`context/projectInstructions.ts`（常驻指令分层加载 / @import 展开 / 有界缓存）。
 *
 * 隔离纪律：不读真实 home —— 用户级 home 一律显式注入（或经 `KernelEnv.withSnapshot`
 * 注入 `ATTESTKERN_HOME`），文件读取一律走注入的假 reader；只有 `FilesystemInstructionReader`
 * 需要真实 IO 的用例落在 `attestkern-cov-h-` 临时根内。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import {
  DEFAULT_INSTRUCTIONS_MAX_BYTES,
  ProjectInstructions,
  type InstructionReader,
} from '../../../../src/kernel/context/projectInstructions.ts';
import {
  ProjectInstructionsLoader,
  DEFAULT_INSTRUCTIONS_TTL_MS,
  MAX_INSTRUCTIONS_CACHE_KEYS,
} from '../../../../src/kernel/context/projectInstructions/projectInstructionsLoader.ts';
import { FilesystemInstructionReader } from '../../../../src/kernel/context/projectInstructions/filesystemInstructionReader.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-h-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 内存文件表读取器：未登记路径一律抛错（模拟 ENOENT）。 */
const readerOf = (files: Readonly<Record<string, string>>): InstructionReader => {
  return async (path: string): Promise<string> => {
    const body = files[path];
    if (body === undefined) {
      throw new Error(`ENOENT ${path}`);
    }
    return body;
  };
};

test('isInside：根自身 / 子路径 / 越界 / 绝对路径逃逸', () => {
  const base = resolve(root);
  assert.equal(ProjectInstructions.isInside(base, base), true);
  assert.equal(ProjectInstructions.isInside(base, join(base, 'a', 'b.md')), true);
  assert.equal(ProjectInstructions.isInside(base, join(base, '..', 'escape.md')), false);
  const absoluteEscaped = process.platform === 'win32' ? 'D:\\outside\\file.md' : '/outside/file.md';
  assert.equal(ProjectInstructions.isInside(base, absoluteEscaped), false);
});

test('homeOf：显式 > 空串回落系统用户目录', () => {
  assert.equal(ProjectInstructions.homeOf('/tmp/explicit'), '/tmp/explicit');
  const fallback = ProjectInstructions.homeOf('');
  assert.ok(fallback === undefined || fallback.length > 0);
  const fallbackOfUndefined = ProjectInstructions.homeOf(undefined);
  assert.ok(fallbackOfUndefined === undefined || fallbackOfUndefined.length > 0);
});

test('userLevelCandidates：显式 home 同时给出 .attestkern 与 .claude；未给时走 AttestHome', () => {
  const home = join(root, 'home');
  const explicit = ProjectInstructions.userLevelCandidates(home);
  assert.ok(explicit.includes(join(home, '.attestkern', 'AGENTS.md')));
  assert.ok(explicit.includes(join(home, '.claude', 'CLAUDE.md')));

  const attestHome = join(root, 'attestkern-home');
  const derived = KernelEnv.withSnapshot({ [ENV.home]: attestHome }, () =>
    ProjectInstructions.userLevelCandidates(undefined),
  );
  assert.ok(derived.includes(join(attestHome, 'AGENTS.md')));
  assert.equal(derived.some((path) => path.includes('.claude')), false, '未注入 home 时不猜 .claude');
});

test('projectLevelCandidates：override 存在时整体取代 AGENTS.md', () => {
  const workspace = join(root, 'ws');
  const normal = ProjectInstructions.projectLevelCandidates(workspace, false);
  assert.deepEqual(normal, [
    join(workspace, 'AGENTS.md'),
    join(workspace, 'CLAUDE.md'),
    join(workspace, 'CLAUDE.local.md'),
  ]);
  const overridden = ProjectInstructions.projectLevelCandidates(workspace, true);
  assert.equal(overridden[0], join(workspace, 'AGENTS.override.md'));
  assert.equal(overridden.includes(join(workspace, 'AGENTS.md')), false);
});

test('subdirLevelCandidates：cwd 在根内按层展开；根自身为空；越界为空', () => {
  const workspace = join(root, 'ws');
  assert.deepEqual(ProjectInstructions.subdirLevelCandidates(workspace, workspace), []);
  const nested = join(workspace, 'pkg', 'src');
  const candidates = ProjectInstructions.subdirLevelCandidates(workspace, nested);
  assert.deepEqual(candidates, [
    join(workspace, 'pkg', 'AGENTS.md'),
    join(workspace, 'pkg', 'CLAUDE.md'),
    join(workspace, 'pkg', 'CLAUDE.local.md'),
    join(workspace, 'pkg', 'src', 'AGENTS.md'),
    join(workspace, 'pkg', 'src', 'CLAUDE.md'),
    join(workspace, 'pkg', 'src', 'CLAUDE.local.md'),
  ]);
  assert.deepEqual(ProjectInstructions.subdirLevelCandidates(workspace, join(root, 'outside')), []);
});

test('hasAgentsOverride / tryRead：存在 true，缺失 null', async () => {
  const workspace = join(root, 'ws');
  const present = readerOf({ [join(workspace, 'AGENTS.override.md')]: 'override' });
  assert.equal(await ProjectInstructions.hasAgentsOverride(workspace, present), true);
  assert.equal(await ProjectInstructions.hasAgentsOverride(workspace, readerOf({})), false);
  assert.equal(await ProjectInstructions.tryRead(join(workspace, 'missing.md'), readerOf({})), null);
});

test('expandImports：相对/嵌套 @import、BOM 容忍、不可读保留原行、越界忽略、深度上限', async () => {
  const workspace = join(root, 'ws');
  const source = join(workspace, 'AGENTS.md');
  const child = join(workspace, 'docs', 'child.md');
  const grandchild = join(workspace, 'docs', 'grand.md');
  const read = readerOf({
    [child]: 'child body\n@import ./grand.md',
    [grandchild]: 'grand body',
  });
  const body = '\uFEFFintro\n@import ./docs/child.md\n@velocity 3\n@@decorator\n@missing.md';
  const expanded = await ProjectInstructions.expandImports(body, source, workspace, read, 0);
  assert.ok(expanded.includes('intro'));
  assert.ok(expanded.includes('child body'));
  assert.ok(expanded.includes('grand body'), '嵌套 import 应递归展开');
  assert.ok(expanded.includes('@velocity 3'), '不可读引用的原行必须保留');
  assert.ok(expanded.includes('@@decorator'), 'raw 以 @ 开头时原行保留');
  assert.ok(expanded.includes('@missing.md'));
  assert.equal(expanded.includes('\uFEFF'), false, 'BOM 必须剥掉');

  const escaped = await ProjectInstructions.expandImports(
    '@import ../outside.md',
    source,
    workspace,
    read,
    0,
  );
  assert.ok(escaped.includes('已忽略越界引用'));

  const atLimit = await ProjectInstructions.expandImports('@import ./docs/child.md', source, workspace, read, 5);
  assert.equal(atLimit, '@import ./docs/child.md', '达到深度上限后原样返回');
});

test('mergeCandidates：跳过不可读/空文件，超预算即停并标记截断', async () => {
  const workspace = join(root, 'ws');
  const small = join(workspace, 'small.md');
  const blank = join(workspace, 'blank.md');
  const big = join(workspace, 'big.md');
  const read = readerOf({
    [small]: 'small rules',
    [blank]: '   \n',
    [big]: 'x'.repeat(400),
  });
  const ctx = { workspaceRoot: workspace, read, maxBytes: 200 };
  const outcome = await ProjectInstructions.mergeCandidates(
    [join(workspace, 'missing.md'), blank, small, big],
    ctx,
  );
  assert.equal(outcome.sections.length, 1);
  assert.equal(outcome.sources[0], small);
  assert.equal(outcome.truncated, true);
  assert.ok(outcome.usedBytes > 0);
});

test('mergeCandidatesByPriority：先保障高优先级，低优先级用剩余预算，输出仍低→高', async () => {
  const workspace = join(root, 'ws');
  const user = join(workspace, 'user.md');
  const project = join(workspace, 'project.md');
  const read = readerOf({
    [user]: `user ${'u'.repeat(400)}`,
    [project]: 'project rules',
  });
  const ctx = { workspaceRoot: workspace, read, maxBytes: 200 };
  const outcome = await ProjectInstructions.mergeCandidatesByPriority(
    [[user], [project], [join(workspace, 'missing.md')]],
    ctx,
  );
  assert.deepEqual(outcome.sources, [project], '高优先级项目级必须在预算内保留');
  assert.equal(outcome.truncated, true, '低优先级放不下标记截断');
  assert.ok(outcome.usedBytes <= ctx.maxBytes);

  const generous = await ProjectInstructions.mergeCandidatesByPriority(
    [[user], [project]],
    { workspaceRoot: workspace, read, maxBytes: 1000 },
  );
  assert.deepEqual(generous.sources, [user, project], '输出顺序为低→高');
  assert.equal(generous.truncated, false);
});

test('appendLlmsTxt：缺失/空白不变更；超预算只标记截断；放得下则附在末尾', async () => {
  const workspace = join(root, 'ws');
  const empty = { sections: [], sources: [], usedBytes: 0, truncated: false };
  const blankCtx = { workspaceRoot: workspace, read: readerOf({}), maxBytes: 100 };
  assert.deepEqual(await ProjectInstructions.appendLlmsTxt(empty, blankCtx), empty);

  const llmsPath = join(workspace, 'llms.txt');
  const read = readerOf({ [llmsPath]: 'docs index' });
  const noRoom = await ProjectInstructions.appendLlmsTxt(empty, { workspaceRoot: workspace, read, maxBytes: 1 });
  assert.equal(noRoom.truncated, true);
  assert.equal(noRoom.sections.length, 0);

  const fitted = await ProjectInstructions.appendLlmsTxt(empty, { workspaceRoot: workspace, read, maxBytes: 1000 });
  assert.equal(fitted.sections.length, 1);
  assert.deepEqual(fitted.sources, [llmsPath]);
  assert.equal(fitted.truncated, false);
});

test('FilesystemInstructionReader：读前有界，超限 fail-closed', async () => {
  const smallPath = join(root, 'small.md');
  const bigPath = join(root, 'big.md');
  writeFileSync(smallPath, 'hello', 'utf8');
  writeFileSync(bigPath, 'y'.repeat(64), 'utf8');
  const unbounded = new FilesystemInstructionReader(0);
  assert.equal(await unbounded.read(smallPath), 'hello');
  const bounded = new FilesystemInstructionReader(8);
  assert.equal(await bounded.read(smallPath), 'hello');
  await assert.rejects(bounded.read(bigPath), /超过读取上限/);
});

test('loadProjectInstructions：分层合并 + llms 段落 + override 取代 + 无指令返回 null', async () => {
  const workspace = join(root, 'ws');
  const cwd = join(workspace, 'pkg');
  const home = join(root, 'home');
  const files: Record<string, string> = {
    [join(home, '.attestkern', 'AGENTS.md')]: 'user personal rule',
    [join(home, '.attestkern', 'CLAUDE.md')]: 'user claude rule',
    [join(workspace, 'AGENTS.md')]: 'project agents rule',
    [join(workspace, 'CLAUDE.md')]: 'project claude rule',
    [join(cwd, 'CLAUDE.local.md')]: 'cwd local rule',
    [join(workspace, 'llms.txt')]: 'llms doc index',
  };
  const result = await ProjectInstructions.loadProjectInstructions({
    workspaceRoot: workspace,
    cwd,
    home,
    read: readerOf(files),
  });
  assert.ok(result !== null);
  const content = result.content;
  assert.ok(content.includes('user personal rule'));
  assert.ok(content.includes('user claude rule'));
  assert.ok(content.includes('project agents rule'));
  assert.ok(content.includes('project claude rule'));
  assert.ok(content.includes('cwd local rule'));
  assert.ok(content.includes('llms doc index'));
  assert.equal(result.sources.length, 6);
  assert.equal(result.truncated, false);
  const userIndex = content.indexOf('user personal rule');
  const projectIndex = content.indexOf('project agents rule');
  const cwdIndex = content.indexOf('cwd local rule');
  assert.ok(userIndex < projectIndex && projectIndex < cwdIndex, '优先级低→高排列');

  // override 整体取代根 AGENTS.md
  files[join(workspace, 'AGENTS.override.md')] = 'override rule';
  const overridden = await ProjectInstructions.loadProjectInstructions({
    workspaceRoot: workspace,
    cwd,
    home,
    read: readerOf(files),
  });
  assert.ok(overridden !== null);
  assert.ok(overridden.content.includes('override rule'));
  assert.equal(overridden.content.includes('project agents rule'), false);

  // includeLlmsTxt:false 不注入文档索引
  const withoutLlms = await ProjectInstructions.loadProjectInstructions({
    workspaceRoot: workspace,
    cwd,
    home,
    read: readerOf(files),
    includeLlmsTxt: false,
  });
  assert.ok(withoutLlms !== null);
  assert.equal(withoutLlms.content.includes('llms doc index'), false);

  // 完全没有指令文件 ⇒ null（调用方跳过注入，而不是注入空串）
  assert.equal(
    await ProjectInstructions.loadProjectInstructions({
      workspaceRoot: join(root, 'empty-ws'),
      home,
      read: readerOf({}),
    }),
    null,
  );
});

test('loadProjectInstructions：默认读器分支（maxBytes > 0 有界 / = 0 无界）', async () => {
  const workspace = join(root, 'real-ws');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, 'AGENTS.md'), 'real project rules', 'utf8');
  const home = join(root, 'real-home');
  const bounded = await ProjectInstructions.loadProjectInstructions({ workspaceRoot: workspace, home });
  assert.ok(bounded !== null);
  assert.ok(bounded.content.includes('real project rules'));
  const unbounded = await ProjectInstructions.loadProjectInstructions({
    workspaceRoot: workspace,
    home,
    maxBytes: 0,
  });
  // maxBytes=0 是「零预算」而不是「无限制」：读器已切到无界读，但任何段落都放不下。
  assert.equal(unbounded, null);
});

test('ProjectInstructionsLoader：miss→set→hit；ttl=0 强制重读；close 后重读', async () => {
  const workspace = join(root, 'cache-ws');
  const home = join(root, 'cache-home');
  const read = readerOf({
    [join(workspace, 'AGENTS.md')]: 'cached rule',
    [join(root, 'cache-ws-2', 'AGENTS.md')]: 'cached rule 2',
  });
  const loader = new ProjectInstructionsLoader(read, DEFAULT_INSTRUCTIONS_TTL_MS, MAX_INSTRUCTIONS_CACHE_KEYS);
  const options = { workspaceRoot: workspace, cwd: workspace, home };
  const first = await loader.loadCached(options);
  const second = await loader.loadCached(options);
  assert.equal(first, second, 'TTL 内应命中同一缓存对象');
  // ttl 只影响「新写入条目」的有效期：用新键以 ttl=0 写入，下一次调用即过期重读。
  const shortLived = new ProjectInstructionsLoader(read, 0, MAX_INSTRUCTIONS_CACHE_KEYS);
  const shortLivedOptions = { ...options, workspaceRoot: join(root, 'cache-ws-2') };
  const firstShort = await shortLived.loadCached(shortLivedOptions);
  const refreshed = await shortLived.loadCached(shortLivedOptions);
  assert.ok(firstShort !== null && refreshed !== null);
  assert.notEqual(firstShort, refreshed, 'ttl=0 时过期重读');
  loader.close();
  const cleared = await loader.loadCached(options);
  assert.notEqual(first, cleared);
});

test('ProjectInstructionsLoader：多键写入有界收敛不抛错', async () => {
  const home = join(root, 'evict-home');
  const read = readerOf({});
  const loader = new ProjectInstructionsLoader(read, DEFAULT_INSTRUCTIONS_TTL_MS, MAX_INSTRUCTIONS_CACHE_KEYS);
  for (let index = 0; index < MAX_INSTRUCTIONS_CACHE_KEYS + 4; index += 1) {
    await loader.loadCached({ workspaceRoot: join(root, `ws-${String(index)}`), home });
  }
  assert.doesNotThrow(() => loader.close());
  assert.equal(DEFAULT_INSTRUCTIONS_MAX_BYTES, 32 * 1024);
});
