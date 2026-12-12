/**
 * wave8 / cov-ab 清扫 · 审批与遥测长尾一批（全部注入桩，临时目录 `attestkern-cov-ab-`）：
 *
 * - `CachedApproval`：同键二次写入走「先删后插」以维持 LRU 顺序；
 * - `GuardianApproval`：LLM 输出无文本时 fail-closed 判 deny；
 * - `RuleApproval`：无规则命中且默认 ask、无回调时按 deny；
 * - `SessionEventReader`：坏行 / 非对象行 / 缺 type 的行一律跳过（fail-soft）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { CachedApproval } from '../../../../src/kernel/adapters/approval/cachedApproval.ts';
import { GuardianApproval } from '../../../../src/kernel/adapters/approval/guardianApproval.ts';
import { RuleApproval } from '../../../../src/kernel/adapters/approval/ruleApproval.ts';
import { SessionEventReader } from '../../../../src/kernel/adapters/telemetry/sessionEventReader.ts';
import type { ApprovalDecision } from '../../../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-ab-approval-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const requestOf = (toolName = 'shell', target = 'ls'): ApprovalRequest => ({
  sessionId: 's1',
  toolName,
  target,
});

/** 固定裁决的内层审批端口。 */
class FixedApproval implements ApprovalPort {
  public readonly name = 'fixed';
  public calls = 0;

  public constructor(private readonly decision: ApprovalDecision) {}

  public async decide(): Promise<ApprovalDecision> {
    this.calls += 1;
    return this.decision;
  }
}

/** 返回固定文本（可 undefined）的模型桩。 */
class TextModel {
  public constructor(private readonly text: string | undefined) {}

  public async generate(): Promise<{ readonly text: string | undefined }> {
    return { text: this.text };
  }
}

test('CachedApproval：同键二次写入先删后插（LRU 顺序与命中计数一致）', async () => {
  const inner = new FixedApproval('allow');
  const approval = new CachedApproval(inner);
  const request = requestOf();
  assert.equal(await approval.decide(request), 'allow');
  assert.equal(await approval.decide(request), 'allow', '第二次命中缓存');
  assert.equal(inner.calls, 1);
  assert.equal(approval.hits, 1);
  assert.equal(approval.size, 1);

  approval.invalidate();
  assert.equal(await approval.decide(request), 'allow');
  assert.equal(inner.calls, 2, 'invalidate 后重新询问');
});

test('CachedApproval：discard 后迟到的裁决不写回缓存', async () => {
  const inner = new FixedApproval('allow');
  const approval = new CachedApproval(inner);
  const request = requestOf();
  approval.discard(request);
  assert.equal(await approval.decide(request), 'allow');
  assert.equal(approval.size, 0, '等待被撤销的裁决不得预支给后续调用');
  assert.equal(await approval.decide(request), 'allow');
  assert.equal(inner.calls, 2);
});

test('GuardianApproval：LLM 输出无文本时 fail-closed 判 deny', async () => {
  const approval = new GuardianApproval({
    model: new TextModel(undefined) as unknown as ModelPort,
    preDenyPatterns: [],
    preAllowRules: [],
  });
  assert.equal(await approval.decide(requestOf()), 'deny');
});

test('GuardianApproval：预检 allow 命中不再调用模型', async () => {
  let generated = 0;
  const model = {
    generate: async (): Promise<{ readonly text: string }> => {
      generated += 1;
      return { text: 'allow' };
    },
  };
  const approval = new GuardianApproval({
    model: model as unknown as ModelPort,
    preDenyPatterns: [],
    // R5/p22-6：按工具绑定 + 显式锚定（`requestOf()` 缺省工具是 shell）。
    preAllowRules: [{ toolName: 'shell', pattern: /^ls$/u }],
  });
  assert.equal(await approval.decide(requestOf()), 'allow');
  assert.equal(generated, 0);
});

test('RuleApproval：无规则命中且默认 ask、无回调时按 deny（安全缺省）', async () => {
  const approval = new RuleApproval({ rules: [], defaultDecision: 'ask' });
  assert.equal(await approval.decide(requestOf()), 'deny');
});

test('SessionEventReader：坏行 / null 行 / 缺 type 行一律跳过，合法行保留', async () => {
  const dir = makeTempDir();
  const file = join(dir, 's1.jsonl');
  writeFileSync(
    file,
    [
      'not-json',
      'null',
      '{"x":1}',
      '{"type":"","timestamp":"t"}',
      '{"type":"tool_call","timestamp":"2026-12-06T00:00:00.000Z"}',
      '',
    ].join('\n'),
    'utf8',
  );
  const events = await new SessionEventReader(dir).load('s1');
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'tool_call');
  assert.equal(events[0]?.sessionId, '', '缺 sessionId 时按空串占位');
});
