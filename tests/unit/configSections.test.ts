/**
 * `ConfigSections` 判据：分区键序、取值同源、视图冻结、未列字段不泄漏。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ResolvedConfig } from '../../src/contracts/ports/config/resolvedConfig.ts';
import {
  CONFIG_SECTION_KEYS,
  ConfigSections,
} from '../../src/contracts/ports/config/configSections.ts';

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

test('ConfigSections.view：一次性构造全部分区并冻结', () => {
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

test('ConfigSections：每个分区内字段不重复（「同一事实两份登记」的机检）', () => {
  // 重复键运行时因对象赋值幂等而无害，但它是「第二份手写」的典型信号，
  // 且会让分区视图的键序与「白名单」直觉不一致。此处钉住零重复。
  for (const [section, keys] of Object.entries(CONFIG_SECTION_KEYS) as [string, readonly string[]][]) {
    const duplicated = keys.filter((key, index) => keys.indexOf(key) !== index);
    assert.deepEqual([...new Set(duplicated)], [], `分区 ${section} 存在重复字段：${duplicated.join(', ')}`);
  }
});

test('ConfigSections：字段只归属一个分区（跨分区重复同样拒绝）', () => {
  const owner = new Map<string, string>();
  const duplicates: string[] = [];
  for (const [section, keys] of Object.entries(CONFIG_SECTION_KEYS) as [string, readonly string[]][]) {
    for (const key of keys) {
      const previous = owner.get(key);
      if (previous !== undefined) duplicates.push(`${key}（${previous} / ${section}）`);
      else owner.set(key, section);
    }
  }
  assert.deepEqual(duplicates, [], `字段跨分区重复登记：${duplicates.join(', ')}`);
});
