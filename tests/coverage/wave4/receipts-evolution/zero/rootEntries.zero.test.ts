/**
 * 0 覆盖清扫 · 保留的顶层子路径入口桶。
 *
 * `src/tools.ts` 与 `src/maintenance.ts` 是具名 re-export 入口；静态 import 覆盖模块体，
 * 这里同时断言对外承诺的运行时符号存在。已退役的四个旧公开桶不再由本文件验证。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_tools_ts from '../../../../../src/tools.ts';
import * as msrc_maintenance_ts from '../../../../../src/maintenance.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/tools.ts',
    namespace: msrc_tools_ts,
    runtimeExports: ['ShellTool', 'ReadFileTool', 'WriteFileTool', 'EditFileTool', 'GlobTool', 'GrepTool'],
  },
  {
    modulePath: 'src/maintenance.ts',
    namespace: msrc_maintenance_ts,
    runtimeExports: ['SessionStorageLocation', 'SessionGc', 'TmpSweep', 'ServeInstance', 'MaintenanceRunner'],
  },
];

test('0 覆盖清扫：顶层子路径入口桶可加载且导出面完整', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
