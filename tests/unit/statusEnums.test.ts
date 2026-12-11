/**
 * 单元测试：状态值表是唯一来源（类型由 `as const` 值表推导）。
 *
 * 防止两件事：① 值表漏项/多项；② 有人又写一份同名字面量数组。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TODO_STATUSES } from '../../src/contracts/ports/runtime/todo/todoStatus.ts';
import { SAFE_MODES } from '../../src/contracts/ports/runtime/supervisor/safeMode.ts';
import { VERIFICATION_STATES } from '../../src/contracts/ports/runtime/completionGate/verificationState.ts';
import { TOOL_ERROR_CODES } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import { GRAPH_NODE_STATUSES } from '../../src/contracts/ports/autonomy/graphNodeStatus.ts';
import { ISOLATION_LEVEL_ORDER } from '../../src/contracts/ports/capability.ts';
import { TRUST_TIER_ORDER } from '../../src/contracts/ports/capability.ts';
import { CONTENT_TRUST_TIERS } from '../../src/contracts/ports/security/trustTier.ts';
import {
  WORKSPACE_TRUST_MODES,
  WORKSPACE_TRUST_SOURCES,
  WORKSPACE_TRUST_IGNORE_REASONS,
} from '../../src/contracts/ports/config/workspaceTrust.ts';
import { DECISION_KINDS } from '../../src/contracts/ports/decision/decisionEngine/decisionKind.ts';
import { RETRIEVAL_ROLES } from '../../src/contracts/ports/retrieval/retrievalRole.ts';
import { ENFORCEMENT_MODES } from '../../src/contracts/ports/security/enforcementMode.ts';
import { REVIEW_SEVERITIES } from '../../src/contracts/ports/tool/review.ts';
import { LSP_DIAGNOSTIC_SEVERITIES } from '../../src/contracts/ports/tool/lsp/lspDiagnosticSeverity.ts';
import { VIDEO_FRAME_FORMATS } from '../../src/contracts/ports/media/mediaTypes/videoFrameFormat.ts';
import { ESCALATION_DECISIONS } from '../../src/contracts/ports/runtime/escalation/escalationDecision.ts';
import { ESCALATION_DENIED_BYS } from '../../src/contracts/ports/runtime/escalation/escalationDeniedBy.ts';
import { APPROVAL_DECISIONS } from '../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import { RULE_DECISIONS } from '../../src/contracts/ports/runtime/ruleDecision.ts';
import { TELEMETRY_PROVENANCES } from '../../src/contracts/ports/runtime/runtimeTelemetry/telemetryProvenance.ts';
import { TELEMETRY_KINDS } from '../../src/contracts/ports/runtime/runtimeTelemetry/telemetryKind.ts';
import { PLAN_STATUSES } from '../../src/contracts/ports/runtime/plan/planStatus.ts';
import { SANDBOX_ACTION_KINDS } from '../../src/contracts/ports/runtime/sandbox/sandboxActionKind.ts';
import { SANDBOX_DENIAL_CATEGORIES } from '../../src/contracts/ports/runtime/sandbox/sandboxDenialCategory.ts';
import { EVOLUTION_SIGNAL_KINDS } from '../../src/contracts/ports/runtime/evolution/signalSource.ts';
import { REASONING_EFFORTS } from '../../src/contracts/ports/model/reasoningEffort.ts';

test('status-enums: 待办 / 监督 / 验证 / 工具错误码值表完整且去重', () => {
  assert.deepEqual([...TODO_STATUSES], ['pending', 'in_progress', 'completed']);
  assert.deepEqual([...SAFE_MODES], ['nominal', 'degraded', 'safe', 'locked']);
  assert.deepEqual([...VERIFICATION_STATES], ['not-run', 'failed', 'unverified']);
  assert.deepEqual(
    [...TOOL_ERROR_CODES],
    ['invalid-arguments', 'policy-denial', 'sandbox-denial', 'timeout', 'execution-error', 'not-found'],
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
    WORKSPACE_TRUST_MODES,
    WORKSPACE_TRUST_SOURCES,
    WORKSPACE_TRUST_IGNORE_REASONS,
    DECISION_KINDS,
    RETRIEVAL_ROLES,
    ENFORCEMENT_MODES,
    REVIEW_SEVERITIES,
    LSP_DIAGNOSTIC_SEVERITIES,
    VIDEO_FRAME_FORMATS,
    ESCALATION_DECISIONS,
    ESCALATION_DENIED_BYS,
    APPROVAL_DECISIONS,
    RULE_DECISIONS,
    TELEMETRY_PROVENANCES,
    TELEMETRY_KINDS,
    PLAN_STATUSES,
    SANDBOX_ACTION_KINDS,
    SANDBOX_DENIAL_CATEGORIES,
    EVOLUTION_SIGNAL_KINDS,
    REASONING_EFFORTS,
  ]) {
    assert.ok(values.length > 0, '值表不得为空');
    assert.equal(new Set(values).size, values.length, '值表不得重复');
  }
});
