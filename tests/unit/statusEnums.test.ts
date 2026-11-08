/**
 * 单元测试：状态值表是唯一来源（类型由 `as const` 值表推导）。
 *
 * 防止两件事：① 值表漏项/多项；② 有人又写一份同名字面量数组。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TODO_STATUSES } from '../../src/contracts/ports/runtime/todo.ts';
import { SAFE_MODES } from '../../src/contracts/ports/runtime/supervisor.ts';
import { VERIFICATION_STATES } from '../../src/contracts/ports/runtime/completionGate.ts';
import { TOOL_ERROR_CODES } from '../../src/contracts/ports/tool/tool.ts';
import { GRAPH_NODE_STATUSES } from '../../src/contracts/ports/autonomy/graphNodeStatus.ts';
import { ISOLATION_LEVEL_ORDER } from '../../src/contracts/ports/capability.ts';
import { TRUST_TIER_ORDER } from '../../src/contracts/ports/capability.ts';
import { CONTENT_TRUST_TIERS } from '../../src/contracts/ports/security/trustTier.ts';

test('status-enums: 待办 / 监督 / 验证 / 工具错误码值表完整且去重', () => {
  assert.deepEqual([...TODO_STATUSES], ['pending', 'in_progress', 'completed']);
  assert.deepEqual([...SAFE_MODES], ['nominal', 'degraded', 'safe', 'locked']);
  assert.deepEqual([...VERIFICATION_STATES], ['not-run', 'failed', 'unverified']);
  assert.deepEqual(
    [...TOOL_ERROR_CODES],
    ['invalid-arguments', 'policy-denial', 'sandbox-denial', 'timeout', 'execution-error'],
  );
  assert.deepEqual([...GRAPH_NODE_STATUSES], ['pending', 'running', 'done', 'failed', 'skipped']);
  assert.deepEqual([...ISOLATION_LEVEL_ORDER], ['in-process', 'vm', 'wasm', 'os-sandbox']);
  assert.deepEqual([...TRUST_TIER_ORDER], ['core', 'signed', 'evolved', 'external']);
  assert.deepEqual([...CONTENT_TRUST_TIERS], ['external', 'file', 'local', 'memory', 'unknown']);
  for (const values of [
    TODO_STATUSES,
    SAFE_MODES,
    VERIFICATION_STATES,
    TOOL_ERROR_CODES,
    GRAPH_NODE_STATUSES,
    ISOLATION_LEVEL_ORDER,
    TRUST_TIER_ORDER,
    CONTENT_TRUST_TIERS,
  ]) {
    assert.equal(new Set(values).size, values.length, '值表不得重复');
  }
});
