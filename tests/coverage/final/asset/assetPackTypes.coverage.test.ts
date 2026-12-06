/**
 * 分域覆盖率收口 · asset：段内纯类型子模块运行时可加载性
 * （v8 对「只被 `import type` 引用」的文件没有执行数据，按 0% 计；
 * 显式运行时导入让这些文件拿到真实的「已加载」口径）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import * as packSigningIdentity from '../../../../src/kernel/asset/assetPackCodec/packSigningIdentity.ts';
import * as packVerification from '../../../../src/kernel/asset/assetPackCodec/packVerification.ts';
import * as publisherTrust from '../../../../src/kernel/asset/assetPackCodec/publisherTrust.ts';
import * as assetPackInstallerOptions from '../../../../src/kernel/asset/assetPackInstaller/assetPackInstallerOptions.ts';
import * as preparedAsset from '../../../../src/kernel/asset/assetPackInstaller/preparedAsset.ts';
import * as tierOutcome from '../../../../src/kernel/asset/assetPackInstaller/tierOutcome.ts';

test('资产包子模块（纯类型）可被运行时加载', () => {
  for (const module of [
    packSigningIdentity,
    packVerification,
    publisherTrust,
    assetPackInstallerOptions,
    preparedAsset,
    tierOutcome,
  ]) {
    assert.equal(typeof module, 'object');
  }
});
