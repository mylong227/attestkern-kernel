/**
 * 分域覆盖率收口 · native：`AttestCliLocator` 残差分支。
 *
 * 文件系统全空（existsSync 恒 false）+ 环境快照没有 `PATH`：
 * - 候选路径逐个不存在 ⇒ 继续走 PATH 分支（`undefined` 按空串处理，不抛错）；
 * - `repoRoot` 向上有界查找失败后回退上两级。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AttestCliLocator } from '../../../../src/kernel/security/attestCliLocator.ts';

test('AttestCliLocator：全空文件系统且缺少 PATH 时定位失败并给出构建指引', () => {
  const locator = new AttestCliLocator(() => false, () => ({}), process);
  assert.equal(locator.tryLocate(), undefined);
  assert.throws(() => locator.locate(), /attestkern-cli/u);
});
