/**
 * final 收口 · `src/kernel/adapters/approval/**`：缓存装饰器的命中/旁路/撤销/淘汰与键构成。
 *
 * 内层审批端口全部注入桩；等待中的裁决用 deferred 控制时序（不 sleep）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CachedApproval } from '../../../../src/kernel/adapters/approval/cachedApproval.ts';
import type { ApprovalDecision } from '../../../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../../src/contracts/ports/runtime/approval/approvalRequest.ts';

const request = (overrides: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  sessionId: 'sess-1',
  toolName: 'shell',
  target: 'rm -rf build',
  args: { cwd: '/w' },
  ...overrides,
});

/** 按队列返回裁决的内层端口桩；队列耗尽后复用最后一个值。 */
class InnerStub implements ApprovalPort {
  public readonly name = 'inner';
  public calls = 0;
  private queue: ApprovalDecision[];

  public constructor(...decisions: ApprovalDecision[]) {
    this.queue = [...decisions];
  }

  public async decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    this.calls += 1;
    const next = this.queue.length > 1 ? this.queue.shift() : this.queue[0];
    return next ?? 'deny';
  }
}

/** 迟迟不返回的内层端口：由测试手动 resolve/reject，用于撤销竞态。 */
class DeferredPort implements ApprovalPort {
  public readonly name = 'deferred';
  public calls = 0;
  public settle: ((decision: ApprovalDecision) => void) | undefined;

  public decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    this.calls += 1;
    return new Promise<ApprovalDecision>((resolve) => {
      this.settle = resolve;
    });
  }
}

test('CachedApproval：未命中问内层并写缓存，命中直接返回且提升 LRU', async () => {
  const inner = new InnerStub('allow');
  const cached = new CachedApproval(inner, { cwd: '/w', policyFingerprint: 'fp' });
  assert.equal(cached.name, 'cached');
  assert.equal(cached.delegate, inner);

  assert.equal(await cached.decide(request()), 'allow');
  assert.equal(inner.calls, 1);
  assert.equal(cached.misses, 1);
  assert.equal(cached.hits, 0);
  assert.equal(cached.size, 1);

  assert.equal(await cached.decide(request()), 'allow');
  assert.equal(inner.calls, 1, '命中不再问内层');
  assert.equal(cached.hits, 1);
});

test('CachedApproval：capflow-confirm 旁路缓存（读写都不过缓存）', async () => {
  const inner = new InnerStub('allow');
  const cached = new CachedApproval(inner);
  const confirm = request({ source: 'capflow-confirm' });
  assert.equal(await cached.decide(confirm), 'allow');
  assert.equal(await cached.decide(confirm), 'allow');
  assert.equal(inner.calls, 2);
  assert.equal(cached.size, 0);
  assert.equal(cached.hits, 0);
  assert.equal(cached.misses, 0);
});

test('CachedApproval：cacheDeny=false 不缓存 deny；true 缓存 deny', async () => {
  const noDeny = new CachedApproval(new InnerStub('deny'), { cacheDeny: false });
  assert.equal(await noDeny.decide(request()), 'deny');
  assert.equal(noDeny.size, 0);

  const inner = new InnerStub('deny');
  const cached = new CachedApproval(inner);
  assert.equal(await cached.decide(request()), 'deny');
  assert.equal(cached.size, 1);
  assert.equal(await cached.decide(request()), 'deny');
  assert.equal(inner.calls, 1, 'deny 命中缓存');
});

test('CachedApproval：超过 maxEntries 按 LRU 淘汰最旧', async () => {
  const inner = new InnerStub('allow');
  const cached = new CachedApproval(inner, { maxEntries: 2 });
  assert.equal(await cached.decide(request({ target: 'a' })), 'allow');
  assert.equal(await cached.decide(request({ target: 'b' })), 'allow');
  assert.equal(await cached.decide(request({ target: 'c' })), 'allow');
  assert.equal(cached.size, 2);
  // 最旧的 a 已被淘汰：再问一次会重新走内层。
  assert.equal(await cached.decide(request({ target: 'a' })), 'allow');
  assert.equal(inner.calls, 4);
});

test('CachedApproval：discard 阻止迟到裁决写回缓存', async () => {
  const inner = new DeferredPort();
  const cached = new CachedApproval(inner);
  const pending = cached.decide(request());
  cached.discard(request());
  assert.equal(cached.size, 0);
  if (inner.settle === undefined) throw new Error('inner not called');
  inner.settle('allow');
  assert.equal(await pending, 'allow', '迟到裁决仍交回原调用方');
  assert.equal(cached.size, 0, '迟到裁决不写回缓存');
});

test('CachedApproval：discard 登记表超过 maxEntries 时淘汰最旧登记', async () => {
  const inner = new DeferredPort();
  const cached = new CachedApproval(inner, { maxEntries: 2 });
  const pending = cached.decide(request({ target: 'a' }));
  cached.discard(request({ target: 'a' }));
  cached.discard(request({ target: 'b' }));
  cached.discard(request({ target: 'c' }));
  if (inner.settle === undefined) throw new Error('inner not called');
  inner.settle('allow');
  assert.equal(await pending, 'allow');
  // a 的撤销登记已被挤出（上限 2）⇒ 迟到裁决重新写回缓存。
  assert.equal(cached.size, 1);
});

/** 多次等待、可分别结算的内层端口（用于同键并发的撤销竞态）。 */
class MultiDeferredPort implements ApprovalPort {
  public readonly name = 'multi-deferred';
  public readonly resolvers: ((decision: ApprovalDecision) => void)[] = [];

  public decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      this.resolvers.push(resolve);
    });
  }
}

test('CachedApproval：同键重试不得消费撤销标记（2026-12-12 CR P2-3）', async () => {
  const inner = new MultiDeferredPort();
  const cached = new CachedApproval(inner);
  const abandoned = cached.decide(request({ callId: 'call-a' }));
  cached.discard(request({ callId: 'call-a' }));
  // 同键重试：callId 不同，不得把 A 的撤销标记消费掉。
  const retry = cached.decide(request({ callId: 'call-b' }));
  inner.resolvers[1]?.('deny');
  assert.equal(await retry, 'deny');
  // A 的迟到 allow 必须被丢弃，不得覆盖已缓存的 deny。
  inner.resolvers[0]?.('allow');
  assert.equal(await abandoned, 'allow', '迟到裁决仍交回原调用方');
  assert.equal(await cached.decide(request({ callId: 'call-c' })), 'deny', '缓存仍是 deny');
});

test('CachedApproval：invalidate 清空缓存；键区分工具名/命令/参数/cwd/指纹', async () => {
  const inner = new InnerStub('allow');
  const cached = new CachedApproval(inner, { cwd: '/w', policyFingerprint: 'fp' });
  await cached.decide(request({ toolName: 'read_file', target: 'a.ts' }));
  await cached.decide(request({ toolName: 'read_file', target: 'b.ts' }));
  await cached.decide(request({ toolName: 'shell', target: 'echo  1' }));
  await cached.decide(request({ toolName: 'shell', target: 'echo  1', args: undefined }));
  assert.equal(cached.size, 4, 'args 缺省与 {cwd} 是不同入参摘要');
  assert.equal(await cached.decide(request({ toolName: 'shell', target: 'echo 1' })), 'allow');
  assert.equal(cached.size, 4, '无损命令键把 `echo  1` 与 `echo 1` 视为同一键（空白规范）');
  cached.invalidate();
  assert.equal(cached.size, 0);
});
