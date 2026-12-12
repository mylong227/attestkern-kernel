/**
 * CR4 批 F 的 util 级收口判据（每条对应一个 ID）：
 *  - R4/p16-3：`HashChain.equal` 对非 ASCII 不再抛裸 `RangeError`（委托 `DigestEquals` 单一实现）；
 *  - R4/p16-5：`WorkspaceGuard` 在根目录本身（`/`、`C:\`）时不再拒绝一切子路径；
 *  - R4/p16-6：自由文本打码覆盖 Basic/Token 认证与 `*_URL` 连接串；
 *  - R4/p15-2：`Shape.nonEmptyArrayOf` 拒绝空数组（文案表用它，空提示不再静默通过）；
 *  - R4/p15-4：`WorkspaceFileWalker` 默认清单不再排除宿主同名源码目录（third-party/target）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterAll, test } from 'vitest';

import { builtinDefaults } from '../../src/kernel/util/builtinDefaults.ts';
import { DigestEquals } from '../../src/kernel/util/digestEquals.ts';
import { HashChain } from '../../src/kernel/util/hashChain.ts';
import { HarnessTexts } from '../../src/kernel/util/harnessTexts/harnessTexts.ts';
import { harnessTextsShape } from '../../src/kernel/util/harnessTexts/harnessTextsValues.ts';
import { SecretRedactor } from '../../src/kernel/util/secretRedactor.ts';
import { Shape } from '../../src/kernel/util/shapeGuard/shape.ts';
import { WorkspaceFileWalker } from '../../src/kernel/util/workspaceFileWalker.ts';
import { WorkspaceGuard } from '../../src/kernel/util/workspaceGuard.ts';

const roots: string[] = [];

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-batchf-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// R4/p16-3：摘要比较的单一实现
// ---------------------------------------------------------------------------

test('CR4/p16-3：HashChain.equal 对等长非 ASCII / 非 hex 输入返回 false（不抛 RangeError）', () => {
  assert.doesNotThrow(() => HashChain.equal('中文', '中文'));
  assert.equal(HashChain.equal('中文', '中文'), false, '非 hex 一律判不等（fail-closed）');
  assert.equal(HashChain.equal('中中', 'xx'), false, '字节长度不同也不得抛 RangeError');
  assert.equal(HashChain.equal('ab', 'abc'), false);
  const digest = HashChain.hash('0'.repeat(64), 'body', '\u0000');
  assert.equal(HashChain.equal(digest, digest), true);
  assert.equal(HashChain.equal(digest, `${digest.slice(0, -1)}0`), false);
});

test('CR4/p16-3：DigestEquals 不再把两个非 hex 串当「都解成空 Buffer」而判相等', () => {
  assert.equal(DigestEquals.same('中', 'x'), false);
  assert.equal(DigestEquals.same('abcd', 'abcd'), true);
  assert.equal(DigestEquals.same('', ''), false);
});

// ---------------------------------------------------------------------------
// R4/p16-5：工作区根就是文件系统根
// ---------------------------------------------------------------------------

test('CR4/p16-5：工作区根为 `/` / `C:\\` 时子路径仍在界内（不再拒绝一切）', () => {
  const root = parse(process.cwd()).root;
  const guard = new WorkspaceGuard(root);
  const inside = process.cwd().slice(root.length);
  assert.ok(inside.length > 0, `cwd 必须位于根之下（root=${root}）`);
  assert.equal(guard.isInside(inside), true, `根目录本身作为工作区时 ${inside} 必须在界内`);
  assert.equal(guard.resolveSafe(inside), process.cwd());
});

// ---------------------------------------------------------------------------
// R4/p16-6：Basic/Token 认证与 *_URL 连接串
// ---------------------------------------------------------------------------

test('CR4/p16-6：Basic / Token 认证方案的令牌段被打码（保留方案名）', () => {
  const basic = SecretRedactor.redactText('Authorization: Basic dXNlcjpwYXNzd29yZA==');
  assert.equal(basic.includes('dXNlcjpwYXNzd29yZA'), false, basic);
  assert.ok(basic.includes('Basic'), '方案名保留，便于排障');
  assert.ok(basic.includes(SecretRedactor.MASK));
  const token = SecretRedactor.redactText('authorization: Token 0123456789abcdef');
  assert.equal(token.includes('0123456789abcdef'), false, token);
});

test('CR4/p16-6：`*_URL` 连接串与裸 URL 内嵌凭据都被打码', () => {
  const database = SecretRedactor.redactText('DATABASE_URL=postgres://app:s3cr3t-pw@db.local:5432/app');
  assert.equal(database.includes('s3cr3t-pw'), false, database);
  const redis = SecretRedactor.redactText('REDIS_URL=redis://:only-password@cache.local');
  assert.equal(redis.includes('only-password'), false, redis);
  const bare = SecretRedactor.redactText('connecting to https://user:passw0rd@example.com/path');
  assert.equal(bare.includes('passw0rd'), false, bare);
  assert.ok(bare.includes('https://'), 'scheme 保留');
  // 对照：不含凭据的普通 URL 不动。
  const plain = 'https://example.com/docs';
  assert.equal(SecretRedactor.redactText(plain), plain);
});

// ---------------------------------------------------------------------------
// R4/p15-2：非空数组守卫（文案表）
// ---------------------------------------------------------------------------

test('CR4/p15-2：Shape.nonEmptyArrayOf 拒绝空数组 / 非法元素，放行非空', () => {
  const check = Shape.nonEmptyArrayOf(Shape.isString);
  assert.equal(check([]), false);
  assert.equal(check(['a']), true);
  assert.equal(check(['a', 1]), false);
  assert.equal(check('a'), false);
});

test('CR4/p15-2：常驻提示被清空（空数组）时形状守卫当场拒绝，而不是静默变成空串', () => {
  const data = structuredClone(builtinDefaults.json('harness-texts')) as {
    prompts: { codingAgent: string[] };
  };
  assert.equal(harnessTextsShape(data), true, '原数据必须通过');
  data.prompts.codingAgent = [];
  assert.equal(harnessTextsShape(data), false, '空文案数组必须被拒绝');
  // 真实加载路径同样不受影响（未污染全局缓存）。
  assert.ok(HarnessTexts.codingAgent('win32', 'pwsh').length > 0);
});

// ---------------------------------------------------------------------------
// R4/p15-4：遍历器的默认忽略清单
// ---------------------------------------------------------------------------

test('CR4/p15-4：宿主把源码放在 third-party/ target/ 时默认不再被排除', async () => {
  const root = tempRoot();
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'main.ts'), 'x\n', 'utf8');
  for (const dir of ['third-party', 'target']) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'vendored.ts'), 'v\n', 'utf8');
  }
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'noise.ts'), 'n\n', 'utf8');

  const walked = await new WorkspaceFileWalker(root).list();
  assert.ok(walked.files.includes('third-party/vendored.ts'), JSON.stringify(walked.files));
  assert.ok(walked.files.includes('target/vendored.ts'), JSON.stringify(walked.files));
  assert.equal(walked.files.includes('node_modules/noise.ts'), false, '通用规则（依赖目录）仍生效');

  const unfiltered = await new WorkspaceFileWalker(root, { defaultIgnores: false }).list();
  assert.ok(unfiltered.files.includes('node_modules/noise.ts'), '可完全接管默认清单');
});
