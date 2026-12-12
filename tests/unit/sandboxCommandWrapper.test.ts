/**
 * 沙箱命令包装晚绑定（2026-12-12 CR R4/p09-1）与可写根校验（R4/p22-4）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'vitest';

import { SandboxCommandWrapper } from '../../src/kernel/adapters/sandbox/sandboxCommandWrapper.ts';
import { SandboxWritableRoot } from '../../src/kernel/adapters/sandbox/sandboxWritableRoot.ts';
import { ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';

/** 断言沙箱可写根校验以机读码拒绝。 */
const isOutsideDenial = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  (error as { code: unknown }).code === ErrorCode.PATH_OUTSIDE_WORKSPACE &&
  /沙箱拒绝 cwd/u.test(error.message);

/** 测试用沙箱：记录 wrap/release 与重建出的根。 */
class RecordingSandbox implements SandboxPort {
  public readonly name = 'recording';
  public readonly wrapped: string[] = [];
  public readonly released: string[] = [];
  public rescopeCalls = 0;

  public constructor(private readonly root: string) {}

  public async check(): Promise<{ readonly allowed: true }> {
    return { allowed: true };
  }

  public wrapCommand(command: string, cwd: string): string {
    this.wrapped.push(`${this.root}|${cwd}|${command}`);
    return `${this.root}|${command}`;
  }

  public rescope(workspaceRoot: string): SandboxPort {
    this.rescopeCalls += 1;
    return new RecordingSandbox(workspaceRoot);
  }

  public releaseWrappedCommand(command: string, cwd: string): void {
    this.released.push(`${this.root}|${cwd}|${command}`);
  }
}

test('ctx 根 == 装配根 ⇒ 直接用装配期实例，不重建', () => {
  const base = new RecordingSandbox('/ws/parent');
  const wrapper = new SandboxCommandWrapper(base, '/ws/parent');
  assert.equal(wrapper.wrap('echo hi', '/ws/parent'), '/ws/parent|echo hi');
  assert.equal(base.rescopeCalls, 0);
});

test('ctx 根 != 装配根 ⇒ rescope 到会话根并复用同根实例；release 落回产出它的实例', () => {
  const base = new RecordingSandbox('/ws/parent');
  const wrapper = new SandboxCommandWrapper(base, '/ws/parent');
  const child = '/ws/parent/.attestkern-worktrees/wt-1';
  const resolvedChild = resolve(child);
  const first = wrapper.wrap('npm test', child);
  const second = wrapper.wrap('npm run build', child);
  assert.equal(base.rescopeCalls, 1, '同一 ctx 根的沙箱实例必须复用');
  assert.equal(first, `${resolvedChild}|npm test`);
  assert.equal(second, `${resolvedChild}|npm run build`);
  wrapper.release(first);
  assert.deepEqual(base.wrapped, [], 'release 不得落到装配期实例');
  assert.equal(wrapper.wrap('echo again', child), `${resolvedChild}|echo again`);
  assert.equal(base.rescopeCalls, 1, '释放后仍复用按根缓存的实例');
});

test('release 幂等：未跟踪/重复释放 no-op', () => {
  const base = new RecordingSandbox('/ws/parent');
  const wrapper = new SandboxCommandWrapper(base, '/ws/parent');
  assert.doesNotThrow(() => wrapper.release('never-wrapped'));
  const wrapped = wrapper.wrap('echo hi', '/ws/parent');
  wrapper.release(wrapped);
  wrapper.release(wrapped);
  assert.deepEqual(base.released, ['/ws/parent|/ws/parent|echo hi']);
});

test('SandboxWritableRoot：根内（含根本身）放行，根外/兄弟前缀拒绝', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-writable-root-'));
  try {
    mkdirSync(join(root, 'sub'), { recursive: true });
    assert.equal(SandboxWritableRoot.requireInside(root, root), root);
    assert.equal(SandboxWritableRoot.requireInside(root, join(root, 'sub')), join(root, 'sub'));
    assert.throws(
      () => SandboxWritableRoot.requireInside(root, join(root, '..', 'outside')),
      isOutsideDenial,
    );
    // 兄弟目录前缀（/x/proj-secret）不是根内。
    assert.throws(
      () => SandboxWritableRoot.requireInside(root, `${root}-secret`),
      isOutsideDenial,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
