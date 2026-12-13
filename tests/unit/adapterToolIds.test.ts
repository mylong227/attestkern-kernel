/**
 * 全适配器工具调用 id 跨步唯一矩阵（M51）：两步调用同一工具 + 授权台账开启，
 * 第二步不再被 duplicate authorization fail-closed 拒绝（审查分区三 P1 的回归判据）。
 *
 * 语义链：模型适配器合成 id → stepAuthorizationGate 以 `dec:<callId>` 签发授权
 * → AuthorizationLedger 拒绝重复签发。合成 id 跨步复现 ⇒ 第二步必然被拒。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AuthorizationLedger } from '../../src/kernel/receipts/authorizationLedger.ts';
import { StepAuthorizationGate } from '../../src/kernel/core/loop/stepAuthorizationGate.ts';
import { ToolCallIdAllocator } from '../../src/kernel/adapters/model/toolCallIdAllocator.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'attestkern-toolids-'));

test('台账矩阵：同一分配器跨步合成的 id 永不重复（模拟两步同工具）', async () => {
  const root = await workspace();
  const ledger = AuthorizationLedger.open(join(root, 'auth.jsonl'), () => Date.parse('2026-11-12T00:00:10.000Z'));
  const allocator = new ToolCallIdAllocator();
  const issue = (callId: string): string => {
    const token = ledger.issue({
      decisionId: `dec:${callId}`,
      requestDigest: 'a'.repeat(64),
      policySnapshotHash: 'b'.repeat(64),
      now: new Date('2026-11-12T00:00:00.000Z'),
    });
    return token.authorizationId;
  };
  // 第一步：id 合成 + 签发 + 消费。
  const step1 = allocator.alloc('ollama-tool');
  const token1 = issue(step1);
  const consumed1 = ledger.consume(token1, 'a'.repeat(64), 'b'.repeat(64), new Date('2026-11-12T00:00:05.000Z'));
  assert.equal(consumed1.ok, true);
  // 第二步：同一工具再次调用——合成 id 必须不同（否则 duplicate fail-closed）。
  const step2 = allocator.alloc('ollama-tool');
  assert.notEqual(step1, step2);
  const token2 = issue(step2);
  assert.equal(token2, `auth:dec:${step2}`);
  const consumed2 = ledger.consume(token2, 'a'.repeat(64), 'b'.repeat(64), new Date('2026-11-12T00:00:15.000Z'));
  assert.equal(consumed2.ok, true, 'second step must not collide with step 1');
});

test('矩阵边界：跨步复现旧方案 id（模拟旧实现）在台账上确实被拒——证明修复必要性', async () => {
  const root = await workspace();
  const ledger = AuthorizationLedger.open(join(root, 'old.jsonl'), () => Date.parse('2026-11-12T00:00:10.000Z'));
  // 旧 Ollama 方案：每响应重置 ⇒ 两步合成出同一个 id（首个同名保持裸名）。
  const step1Id = 'read_file';
  const step2Id = 'read_file';
  assert.equal(step1Id, step2Id);
  const token = ledger.issue({
    decisionId: `dec:${step1Id}`,
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: 'b'.repeat(64),
    now: new Date('2026-11-12T00:00:00.000Z'),
  });
  ledger.consume(
    token.authorizationId,
    'a'.repeat(64),
    'b'.repeat(64),
    new Date('2026-11-12T00:00:05.000Z'),
  );
  assert.throws(
    () =>
      ledger.issue({
        decisionId: `dec:${step2Id}`,
        requestDigest: 'a'.repeat(64),
        policySnapshotHash: 'b'.repeat(64),
        now: new Date('2026-11-12T00:00:10.000Z'),
      }),
    /duplicate authorization/,
  );
});

test('R4/p11-2：新 runtime 续跑同一会话 ⇒ 首个合成 id 不被历史 seenIds 误拒', async () => {
  const root = await workspace();
  const path = join(root, 'session-auth.jsonl');
  const digest = 'a'.repeat(64);
  const snapshot = 'b'.repeat(64);
  // 旧 runtime：一次工具调用已签发并消费（历史 seenIds 里有旧合成 id）。
  const previousRuntime = AuthorizationLedger.open(path);
  const previousId = new ToolCallIdAllocator().alloc('ollama-tool');
  const previousToken = previousRuntime.issue({
    decisionId: `dec:${previousId}`,
    requestDigest: digest,
    policySnapshotHash: snapshot,
  });
  assert.equal(
    previousRuntime.consume(previousToken.authorizationId, digest, snapshot).ok,
    true,
  );

  // 新 runtime：重新打开同一会话的台账 + 全新分配器；首个合成 id 不得撞历史。
  const resumedRuntime = AuthorizationLedger.open(path);
  const resumedId = new ToolCallIdAllocator().alloc('ollama-tool');
  const gate = new StepAuthorizationGate(resumedRuntime);
  const result = gate.authorize(
    { id: resumedId, name: 'read_file', arguments: {} },
    digest,
    'allow',
    snapshot,
  );
  assert.notEqual(result.denialCode, 'DUPLICATE_AUTHORIZATION', '续跑首个调用不得被误拒');
  assert.ok(result.token !== undefined, '门禁 allow 且 id 不撞历史 ⇒ 必须签发令牌');
});

test('MockModel：不同实例的工具调用 id 不同（续跑会话不得撞历史授权）', async () => {
  const { MockModel } = await import('../../src/kernel/adapters/model/mockModel.ts');
  const first = await new MockModel().generate({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
  const second = await new MockModel().generate({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
  const firstId = first.toolCalls?.[0]?.id;
  const secondId = second.toolCalls?.[0]?.id;
  assert.ok(typeof firstId === 'string' && firstId.startsWith('mock_call_'), '保留 mock 前缀供会话摘要识别');
  assert.ok(typeof secondId === 'string');
  assert.notEqual(firstId, secondId, '第二个实例不得复用第一个实例的调用 id');
});
