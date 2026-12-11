/**
 * 0 覆盖清扫 · `asset` / `capability` / `workbench` / `autonomy`（5 个文件）。
 * 
 * 均为装配/运行期注入点与只读视图的声明，无运行时可调用面：import 即覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_asset_assetPackInstaller_assetPackInstallerOptions_ts from '../../../../../src/kernel/asset/assetPackInstaller/assetPackInstallerOptions.ts';
import * as msrc_kernel_asset_assetPackInstaller_preparedAsset_ts from '../../../../../src/kernel/asset/assetPackInstaller/preparedAsset.ts';
import * as msrc_kernel_capability_capabilityRegistry_capabilityRegistryOptions_ts from '../../../../../src/kernel/capability/capabilityRegistry/capabilityRegistryOptions.ts';
import * as msrc_kernel_workbench_workbenchServer_workbenchServerOptions_ts from '../../../../../src/kernel/workbench/workbenchServer/workbenchServerOptions.ts';
import * as msrc_kernel_autonomy_workflowRunner_runContext_ts from '../../../../../src/kernel/autonomy/workflowRunner/runContext.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/asset/assetPackInstaller/assetPackInstallerOptions.ts',
    namespace: msrc_kernel_asset_assetPackInstaller_assetPackInstallerOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/asset/assetPackInstaller/preparedAsset.ts',
    namespace: msrc_kernel_asset_assetPackInstaller_preparedAsset_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/capability/capabilityRegistry/capabilityRegistryOptions.ts',
    namespace: msrc_kernel_capability_capabilityRegistry_capabilityRegistryOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/workbench/workbenchServer/workbenchServerOptions.ts',
    namespace: msrc_kernel_workbench_workbenchServer_workbenchServerOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/autonomy/workflowRunner/runContext.ts',
    namespace: msrc_kernel_autonomy_workflowRunner_runContext_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · asset/capability/workbench/autonomy：5 个声明文件可加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
