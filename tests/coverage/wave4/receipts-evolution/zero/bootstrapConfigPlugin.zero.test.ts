/**
 * 0 覆盖清扫 · `bootstrap` / `config` / `plugin`（7 个文件）。
 * 
 * 装配入参、装配产物描述与端口声明；无运行时可调用面：import 即覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_bootstrap_attestKernelAssembler_workbenchStartInput_ts from '../../../../../src/kernel/bootstrap/attestKernelAssembler/workbenchStartInput.ts';
import * as msrc_kernel_bootstrap_attestKernelReceipts_receiptsBundle_ts from '../../../../../src/kernel/bootstrap/attestKernelReceipts/receiptsBundle.ts';
import * as msrc_kernel_config_configToolRegistry_defaultToolsResult_ts from '../../../../../src/kernel/config/configToolRegistry/defaultToolsResult.ts';
import * as msrc_kernel_config_memoryStackAssembler_memoryStack_ts from '../../../../../src/kernel/config/memoryStackAssembler/memoryStack.ts';
import * as msrc_kernel_config_skillStackAssembler_skillStack_ts from '../../../../../src/kernel/config/skillStackAssembler/skillStack.ts';
import * as msrc_kernel_plugin_pluginRegistry_pluginRegistryOptions_ts from '../../../../../src/kernel/plugin/pluginRegistry/pluginRegistryOptions.ts';
import * as msrc_kernel_plugin_registrySourcesShared_registrySource_ts from '../../../../../src/kernel/plugin/registrySourcesShared/registrySource.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/bootstrap/attestKernelAssembler/workbenchStartInput.ts',
    namespace: msrc_kernel_bootstrap_attestKernelAssembler_workbenchStartInput_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/bootstrap/attestKernelReceipts/receiptsBundle.ts',
    namespace: msrc_kernel_bootstrap_attestKernelReceipts_receiptsBundle_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/config/configToolRegistry/defaultToolsResult.ts',
    namespace: msrc_kernel_config_configToolRegistry_defaultToolsResult_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/config/memoryStackAssembler/memoryStack.ts',
    namespace: msrc_kernel_config_memoryStackAssembler_memoryStack_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/config/skillStackAssembler/skillStack.ts',
    namespace: msrc_kernel_config_skillStackAssembler_skillStack_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/plugin/pluginRegistry/pluginRegistryOptions.ts',
    namespace: msrc_kernel_plugin_pluginRegistry_pluginRegistryOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/plugin/registrySourcesShared/registrySource.ts',
    namespace: msrc_kernel_plugin_registrySourcesShared_registrySource_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · bootstrap/config/plugin：7 个装配声明文件可加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
