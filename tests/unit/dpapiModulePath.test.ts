/**
 * DPAPI PowerShell 模块路径归一化判据：5.1 模块目录必须在首位，且不重复。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Dpapi } from '../../src/kernel/config/dpapi.ts';

const dpapi = new Dpapi();

test('Dpapi：5.1 模块目录提到 PSModulePath 首位（大小写不敏感去重）', () => {
  const path = dpapi.modulePathWithWindowsPowerShellFirst(
    'C:\\Program Files\\PowerShell\\7\\Modules;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules;C:\\Custom',
    'C:\\Windows',
  );
  const parts = path.split(';');
  assert.equal(parts[0], 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');
  assert.equal(parts.filter((part) => part.toLowerCase() === parts[0]?.toLowerCase()).length, 1);
  assert.deepEqual(parts.slice(1), ['C:\\Program Files\\PowerShell\\7\\Modules', 'C:\\Custom']);
});

test('Dpapi：空 PSModulePath 只返回 5.1 目录', () => {
  assert.equal(
    dpapi.modulePathWithWindowsPowerShellFirst('', 'D:\\Windows'),
    'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
  );
});
