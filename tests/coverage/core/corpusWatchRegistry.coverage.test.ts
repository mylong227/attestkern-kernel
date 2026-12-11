/**
 * 覆盖率补测（域 D / context）：`CorpusWatchRegistry`。
 *
 * 用桩 `fs.watch` 覆盖真实文件系统难以稳定触发的三条路径：
 *  - watcher 抛错（平台不支持递归 watch）⇒ 永久降级并计数；
 *  - watcher 运行时 `error` 事件 ⇒ 关闭并永久降级；
 *  - stat 签名枚举失败 ⇒ 返回 null（调用方回落内容哈希）。
 * 另覆盖脏标记/路径归一化/哨兵上限/观测计数等确定性语义。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

/** 桩 watch 状态。 */
const state = vi.hoisted(() => ({
  mode: 'ok' as 'ok' | 'throw',
  failClose: false,
  watchers: [] as Array<{
    readonly on: (event: string, cb: () => void) => unknown;
    readonly emit: (event: string) => void;
    readonly unref: () => void;
    readonly close: () => void;
  }>,
  watchCalls: 0,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    watch: (): unknown => {
      state.watchCalls += 1;
      if (state.mode === 'throw') throw new Error('recursive watch unsupported');
      const listeners = new Map<string, Array<() => void>>();
      let closed = false;
      const watcher = {
        on: (event: string, cb: () => void): unknown => {
          const list = listeners.get(event) ?? [];
          list.push(cb);
          listeners.set(event, list);
          return watcher;
        },
        emit: (event: string): void => {
          for (const cb of listeners.get(event) ?? []) cb();
        },
        unref: (): void => {},
        close: (): void => {
          if (state.failClose) throw new Error('already closed');
          closed = true;
        },
        isClosed: (): boolean => closed,
      };
      state.watchers.push(watcher);
      return watcher;
    },
  };
});

import { CorpusWatchRegistry } from '../../../src/kernel/context/corpusWatchRegistry.ts';

test('ensure/isActive/isDirty/clearDirty/close 的确定性语义', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  state.mode = 'ok';
  const registry = new CorpusWatchRegistry(true);
  try {
    assert.equal(registry.isActive(root), false);
    registry.ensure(root);
    assert.equal(registry.isActive(root), true);
    // 幂等：已建 watcher 不再重复 watch。
    const callsAfterFirst = state.watchCalls;
    registry.ensure(root);
    assert.equal(state.watchCalls, callsAfterFirst);

    assert.equal(registry.isDirty(root), false);
    registry.markChanged(root, 'src\\a.ts');
    assert.equal(registry.isDirty(root), true);
    assert.deepEqual([...(registry.changedPaths(root) ?? [])], ['src/a.ts']);
    registry.clearDirty(root);
    assert.equal(registry.isDirty(root), false);
    assert.equal(registry.changedPaths(root), undefined);

    registry.close(root);
    assert.equal(registry.isActive(root), false);
    // 重复 close 是 no-op。
    registry.close(root);
    registry.closeAll();
  } finally {
    registry.closeAll();
    rmSync(root, { recursive: true, force: true });
  }
});

test('watcher.close 抛错（平台差异）被吞掉，不影响关闭语义', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  state.mode = 'ok';
  const registry = new CorpusWatchRegistry(true);
  try {
    registry.ensure(root);
    state.failClose = true;
    assert.doesNotThrow(() => registry.close(root));
    assert.equal(registry.isActive(root), false);
  } finally {
    state.failClose = false;
    rmSync(root, { recursive: true, force: true });
  }
});

test('watcher 运行时 error ⇒ 关闭 watcher 并永久降级（不再重建）', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  state.mode = 'ok';
  const registry = new CorpusWatchRegistry(true);
  try {
    registry.ensure(root);
    const watcher = state.watchers.at(-1);
    assert.ok(watcher !== undefined);
    watcher.emit('error');
    assert.equal(registry.isActive(root), false);
    assert.equal(registry.stats().watcherFallbacks, 1);
    const callsBefore = state.watchCalls;
    registry.ensure(root);
    assert.equal(state.watchCalls, callsBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('watch() 抛错（平台不支持）⇒ 降级且不抛', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  state.mode = 'throw';
  const registry = new CorpusWatchRegistry(true);
  try {
    assert.doesNotThrow(() => registry.ensure(root));
    assert.equal(registry.isActive(root), false);
    assert.equal(registry.stats().watcherFallbacks, 1);
  } finally {
    state.mode = 'ok';
    rmSync(root, { recursive: true, force: true });
  }
});

test('关闭开关时不建立 watcher；观测计数与 stat 签名兜底', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  const disabled = new CorpusWatchRegistry(false);
  const callsBefore = state.watchCalls;
  try {
    disabled.ensure(root);
    assert.equal(state.watchCalls, callsBefore);
    assert.equal(disabled.isActive(root), false);

    disabled.noteStatReuse();
    disabled.noteFullHash();
    disabled.notePathReuse();
    assert.deepEqual(disabled.stats(), {
      statReuses: 1,
      fullHashes: 1,
      pathReuses: 1,
      watcherFallbacks: 0,
    });

    // 根不存在 ⇒ 枚举抛错 ⇒ 返回 null（调用方回落全量内容哈希）。
    assert.equal(disabled.statSignature(join(root, 'no-such-dir')), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('变更路径归一化与上限哨兵：null 哨兵 / Buffer / 超上限收敛', () => {
  const root = '/virtual-workspace';
  const registry = new CorpusWatchRegistry(false);
  registry.markChanged(root, null);
  assert.equal(registry.isDirty(root), true);
  assert.equal(registry.changedPaths(root), undefined);

  const buffered = new CorpusWatchRegistry(false);
  buffered.markChanged(root, Buffer.from('src\\b.ts'));
  assert.deepEqual([...(buffered.changedPaths(root) ?? [])], ['src/b.ts']);

  const overflow = new CorpusWatchRegistry(false);
  for (let index = 0; index < CorpusWatchRegistry.MAX_PENDING_CHANGES + 1; index += 1) {
    overflow.markChanged(root, `src/f${String(index)}.ts`);
  }
  assert.equal(overflow.changedPaths(root), undefined);
  overflow.clearDirty(root);
  assert.equal(overflow.isDirty(root), false);
});
