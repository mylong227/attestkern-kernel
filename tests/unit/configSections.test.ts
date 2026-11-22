/**
 * `ConfigSections` 判据：分区键序、取值同源、视图冻结、未列字段不泄漏。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ResolvedConfig } from '../../src/contracts/ports/config/resolvedConfig.ts';
import {
  CONFIG_SECTION_KEYS,
  ConfigSections,
} from '../../src/kernel/config/configSections.ts';

const config = {
  model: { name: 'm' },
  reasoning: 'high',
  turnTokenBudget: 100,
  turnCostEnvelopeUsd: 0.5,
  workspaceRoot: '/workspace',
  planMode: true,
  auditRecords: true,
  tools: { list: () => [] },
  promptInjectionGuard: 'enforce',
  selfVerify: { enabled: true },
  rbac: { enabled: true },
  sandbox: { name: 'sandbox' },
  extraNotInSections: 'secret',
} as unknown as ResolvedConfig;

test('ConfigSections：视图键序与白名单一致', () => {
  const model = ConfigSections.of(config, 'model');
  assert.deepEqual(Object.keys(model), [...CONFIG_SECTION_KEYS.model]);
  assert.equal(model.reasoning, 'high');
  assert.equal(model.turnTokenBudget, 100);
});

test('ConfigSections：视图取值与 config 同源且冻结', () => {
  const workspace = ConfigSections.of(config, 'workspace');
  assert.equal(workspace.workspaceRoot, '/workspace');
  assert.equal(workspace.planMode, true);
  assert.equal(workspace.auditRecords, true);
  assert.ok(Object.isFrozen(workspace));
  assert.equal('extraNotInSections' in workspace, false, '未列字段不得泄漏');
});

test('ConfigSections.view：一次性构造 7 分区并冻结', () => {
  const view = ConfigSections.view(config);
  assert.ok(Object.isFrozen(view));
  assert.equal(view.model.reasoning, 'high');
  assert.equal(view.workspace.workspaceRoot, '/workspace');
  assert.equal(view.security.sandbox, config.sandbox);
});

test('ConfigSections：端口引用原样透传（不复制/不包装）', () => {
  const security = ConfigSections.of(config, 'security');
  assert.equal(security.sandbox, config.sandbox);
});
