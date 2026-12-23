/**
 * 覆盖补测：目标目录下的**纯类型小模块**（基线 0%）。
 *
 * 这些文件只有 `export interface` / `export type`，运行期没有任何导出；基线为 0% 是因为
 * 全仓没有任何测试在运行期加载它们（类型导入被 esbuild 擦除）。这里做一次运行期加载，
 * 把「模块可加载、无运行期导出」钉成显式判据，避免以后有人误加运行期代码。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import * as indexedCorpus from '../../../../src/kernel/context/contextEngine/indexedCorpus.ts';
import * as queryResult from '../../../../src/kernel/context/contextEngine/queryResult.ts';
import * as resolvedKnobs from '../../../../src/kernel/context/repoMap/repoMapContextEngine/resolvedRepoMapKnobs.ts';
import * as assetPackInstallerOptions from '../../../../src/kernel/asset/assetPackInstaller/assetPackInstallerOptions.ts';
import * as preparedAsset from '../../../../src/kernel/asset/assetPackInstaller/preparedAsset.ts';
import * as capabilityRegistryOptions from '../../../../src/kernel/capability/capabilityRegistry/capabilityRegistryOptions.ts';
import * as longHorizonTurnRecord from '../../../../src/kernel/autonomy/longHorizonCoordinator/longHorizonTurnRecord.ts';

test('目标目录的纯类型模块可运行期加载，且不泄漏运行期导出', () => {
  const modules: readonly [string, Record<string, unknown>][] = [
    ['indexedCorpus', indexedCorpus],
    ['queryResult', queryResult],
    ['resolvedRepoMapKnobs', resolvedKnobs],
    ['assetPackInstallerOptions', assetPackInstallerOptions],
    ['preparedAsset', preparedAsset],
    ['capabilityRegistryOptions', capabilityRegistryOptions],
    ['longHorizonTurnRecord', longHorizonTurnRecord],
  ];
  for (const [name, module] of modules) {
    assert.deepEqual(Object.keys(module), [], `${name} 是纯类型模块，不应有运行期导出`);
  }
});
