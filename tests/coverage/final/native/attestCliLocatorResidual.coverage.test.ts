/**
 * 分域覆盖率收口 · native：`AttestCliLocator` 残差分支。
 *
 * 文件系统全空（existsSync 恒 false）+ 环境快照没有 `PATH`：
 * - 候选路径逐个不存在 ⇒ 继续走 PATH 分支（`undefined` 按空串处理，不抛错）；
 * - `repoRoot` 向上到达盘根后 break 并回退上两级。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

afterEach(() => {
  vi.doUnmock('node:fs');
  vi.resetModules();
});

test('AttestCliLocator：全空文件系统 + 缺 PATH ⇒ repoRoot 到盘根 break，定位失败并给出构建指引', async () => {
  vi.resetModules();
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, existsSync: (): boolean => false };
  });
  try {
    const module = await import('../../../../src/kernel/native/attestCliLocator.ts');
    const located = KernelEnv.withSnapshot({}, () => module.AttestCliLocator.tryLocate());
    assert.equal(located, undefined);
    assert.throws(() => module.AttestCliLocator.locate(), /attestkern-cli/u);
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});
