/**
 * 契约测试：沙箱端口（fail-closed 面）。
 *
 * `PolicySandbox` 的两条闸门都是**默认拒绝**：
 *  - 命令：命中危险规则（删除 / 解释器 -e / 提权 …）即拒绝，并给出 `category: 'command'`；
 *  - 路径：工作区外即拒绝，并给出 `category: 'path'`。
 *
 * 断言刻意避开具体规则文案（文案会调），只钉「拦不拦 + 类别 + 原因非空」这类对外语义。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { PassthroughSandbox, PolicySandbox } from '../../src/index.ts';
import { LinuxUnshareSandbox } from '../../src/sandbox.ts';

/** 每个用例独立工作区，避免依赖进程 cwd。 */
const withSandbox = (run: (sandbox: PolicySandbox, workspaceRoot: string) => Promise<void>): Promise<void> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-sandbox-'));
  try {
    return run(new PolicySandbox({ workspaceRoot }), workspaceRoot);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

/** 平台中立的「工作区外绝对路径」（与 safeFs 用例同一口径）。 */
const OUTSIDE = process.platform === 'win32' ? 'D:/Windows/system.ini' : '/etc/passwd';

test('PolicySandbox 拦截递归删除命令', async () => {
  await withSandbox(async (sandbox) => {
    const decision = await sandbox.check({ kind: 'command', target: 'rm -rf /' });
    assert.equal(decision.allowed, false);
    assert.equal(decision.category, 'command');
    assert.ok((decision.reason ?? '').length > 0, '拒绝必须给出原因');
  });
});

test('PolicySandbox 拦截解释器内联执行（-e / -c）', async () => {
  await withSandbox(async (sandbox) => {
    const decision = await sandbox.check({ kind: 'command', target: 'node -e "process.exit(0)"' });
    assert.equal(decision.allowed, false);
    assert.equal(decision.category, 'command');
  });
});

test('PolicySandbox 对普通命令放行', async () => {
  await withSandbox(async (sandbox) => {
    const decision = await sandbox.check({ kind: 'command', target: 'echo hi' });
    assert.equal(decision.allowed, true);
  });
});

test('PolicySandbox 拒绝工作区外路径', async () => {
  await withSandbox(async (sandbox) => {
    const decision = await sandbox.check({ kind: 'file_read', target: OUTSIDE });
    assert.equal(decision.allowed, false);
    assert.equal(decision.category, 'path');
  });
});

test('PolicySandbox 放行工作区内路径', async () => {
  await withSandbox(async (sandbox, workspaceRoot) => {
    const decision = await sandbox.check({ kind: 'file_read', target: join(workspaceRoot, 'src', 'a.ts') });
    assert.equal(decision.allowed, true);
  });
});

test('PolicySandbox 的 extraPatterns 叠加在默认黑名单之上', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-sandbox-extra-'));
  try {
    const sandbox = new PolicySandbox({ workspaceRoot, extraPatterns: [/curl\s+http:\/\//u] });
    const blocked = await sandbox.check({ kind: 'command', target: 'curl http://example.com' });
    assert.equal(blocked.allowed, false, '自定义危险模式必须生效');
    const allowed = await sandbox.check({ kind: 'command', target: 'echo hi' });
    assert.equal(allowed.allowed, true, '未命中任何模式时不得误伤');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('PolicySandbox 在命令空白被归一化后仍能命中', async () => {
  await withSandbox(async (sandbox) => {
    const decision = await sandbox.check({ kind: 'command', target: 'rm    -rf   /' });
    assert.equal(decision.allowed, false, '多空格不得绕过危险命令规则');
  });
});

test('PassthroughSandbox 全部放行（对照组）', async () => {
  const sandbox = new PassthroughSandbox();
  assert.equal((await sandbox.check({ kind: 'command', target: 'rm -rf /' })).allowed, true);
  assert.equal((await sandbox.check({ kind: 'file_read', target: OUTSIDE })).allowed, true);
});

test('LinuxUnshareSandbox 的 restricted 命令含网络命名空间（-n）', () => {
  // 2026-11-07 审计 P0：此前只给 `-rm`，沙箱内网络全通，「restricted 档断网」承诺是假的。
  const sandbox = new LinuxUnshareSandbox('/tmp/workspace');
  const argv = sandbox.dryRun('/bin/sh', ['-c', 'echo hi'], '/tmp/workspace');
  assert.equal(argv[0], 'unshare');
  const flags = argv.slice(1).find((arg) => arg.startsWith('-') && !arg.startsWith('--'));
  assert.ok(flags !== undefined, '必须给出短选项簇');
  for (const flag of ['r', 'm', 'n']) {
    assert.ok(flags.includes(flag), `短选项簇缺少 -${flag}：${flags}`);
  }
  assert.ok(argv.includes('--mount-proc'));
  assert.ok(argv.includes('--map-root-user'));
  // 命令与参数必须在 `--` 之后（守卫不得把命令解释成 unshare 选项）。
  const separator = argv.indexOf('--');
  assert.deepEqual(argv.slice(separator + 1), ['/bin/sh', '-c', 'echo hi']);
});
