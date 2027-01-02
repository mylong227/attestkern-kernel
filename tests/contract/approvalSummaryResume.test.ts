import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AttestKernel,
  JsonlStorage,
  type AgentResult,
  type ApprovalPort,
  type ModelPort,
} from '../../src/index.ts';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'approval-summary-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

interface Fixture {
  readonly kernel: Awaited<ReturnType<typeof AttestKernel.create>>;
  readonly decide: ReturnType<typeof vi.fn<ApprovalPort['decide']>>;
}

/** 打开内核：审批永远挂起（第一个 decide 永不返回），宿主只回决定。 */
const open = async (model: ModelPort, extra?: { readonly ttlMs?: number }): Promise<Fixture> => {
  const decide = vi.fn<ApprovalPort['decide']>().mockImplementation(() => new Promise(() => {}));
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    storage: new JsonlStorage(join(root, 'sessions')),
    model,
    approvals: { name: 'host', permitsEverything: false, decide },
    sandbox: { name: 'passthrough', check: async () => ({ allowed: true, reason: undefined, category: 'path' as const }) },
    workbench: false,
    maxSteps: 3,
    config: {
      approvalSuspend: true,
      ...(extra?.ttlMs !== undefined ? { approvalResumeTtlMs: extra.ttlMs } : {}),
    },
  });
  return { kernel, decide };
}

const WRITE_MODEL: ModelPort = {
  name: 'request',
  generate: async () => ({ toolCalls: [{ id: 'probe', name: 'write_file', arguments: { path: 'docs/plan.md', content: 'x' } }] }),
};

/** 挂起等待（审批超时缺省 5 分钟，用假时钟加速到挂起收尾；与 interruptResume 契约测试同模式）。 */
const suspendVia = async (turn: Promise<AgentResult>, decide: ReturnType<typeof vi.fn>): Promise<AgentResult> => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await vi.waitFor(() => expect(decide).toHaveBeenCalled(), { timeout: 5_000 });
    await vi.runOnlyPendingTimersAsync();
    return await turn;
  } finally {
    vi.useRealTimers();
  }
}

it('SA-02：挂起审批携带统一摘要（独立维度轴）与有效期', async () => {
  const { kernel, decide } = await open(WRITE_MODEL);
  let suspended: AgentResult;
  try {
    suspended = await suspendVia(kernel.runTask('write a plan'), decide);
  } finally {
    await kernel.close();
  }
  expect(suspended.interrupted).toBe(true);
  const pending = suspended.pendingRequests![0]!;
  expect(decide).toHaveBeenCalledTimes(1);
  // 独立维度轴：写文件 = 落盘 + 改状态，不是只读、不联网。
  expect(pending.summary).toMatchObject({
    tool: 'write_file',
    intentKind: 'write',
    risk: 'medium',
    effectClass: 'STATE_MUTATING',
    axes: { readOnly: false, touchesNetwork: false, writesFiles: true, mutatesState: true },
  });
  expect(pending.summary!.statement).toContain('写入');
  expect(pending.summary!.statement).toContain('docs/plan.md');
  // 有效期已持久化且指向未来。
  expect(pending.expiresAtMs).toBeGreaterThan(pending.createdAtMs);
  // 挂起事件同样携带（宿主从事件流即可展示，无需接触内部执行上下文）。
  const interrupted = suspended.events.find((event) => event.type === 'turn_interrupted');
  const recorded = (interrupted!.payload as { pendingRequests: { summary?: { axes?: Record<string, boolean> }; expiresAtMs?: number }[] })
    .pendingRequests[0]!;
  expect(recorded.summary?.axes).toMatchObject({ writesFiles: true, mutatesState: true });
  expect(recorded.expiresAtMs).toBe(pending.expiresAtMs);
});

it('SA-02：只读工具的摘要按只读轴投影', async () => {
  const readModel: ModelPort = {
    name: 'request',
    generate: async () => ({ toolCalls: [{ id: 'probe', name: 'list_dir', arguments: { path: '.' } }] }),
  };
  const { kernel, decide } = await open(readModel);
  let suspended: AgentResult;
  try {
    suspended = await suspendVia(kernel.runTask('list files'), decide);
  } finally {
    await kernel.close();
  }
  const pending = suspended.pendingRequests![0]!;
  expect(pending.summary).toMatchObject({
    intentKind: 'read',
    effectClass: 'READ_ONLY',
    axes: { readOnly: true, touchesNetwork: false, writesFiles: false, mutatesState: false },
  });
});

it('SA-02：审批过期后恢复入口拒绝该决定，必须重新审批', async () => {
  const { kernel, decide } = await open(WRITE_MODEL, { ttlMs: 30 });
  let suspended: AgentResult;
  try {
    suspended = await suspendVia(kernel.runTask('write a plan'), decide);
  } finally {
    await kernel.close();
  }
  const { sessionId } = suspended;
  const { requestId, resumeToken } = suspended.pendingRequests![0]!;
  await new Promise((resolve) => setTimeout(resolve, 60));
  const second = await open({ name: 'finish', generate: async () => ({ text: 'done' }) });
  try {
    // 过期决定一律拒绝且必须明示原因（授权语境已不可信，须重新审批）。
    await expect(second.kernel.resumeSuspended(sessionId, [{ requestId, resumeToken, action: 'approve' }]))
      .rejects.toThrow(/已过期.*RESUME_INVALID|RESUME_INVALID.*已过期|已过期/u);
  } finally {
    await second.kernel.close();
  }
});

it('SA-02：有效期内恢复照常执行（摘要不妨碍恢复）', async () => {
  const decide = vi.fn<ApprovalPort['decide']>().mockResolvedValue('allow')
    .mockImplementationOnce(() => new Promise(() => {}));
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    storage: new JsonlStorage(join(root, 'sessions')),
    model: WRITE_MODEL,
    approvals: { name: 'host', permitsEverything: false, decide },
    sandbox: { name: 'passthrough', check: async () => ({ allowed: true, reason: undefined, category: 'path' as const }) },
    workbench: false,
    maxSteps: 3,
    config: { approvalSuspend: true, approvalResumeTtlMs: 60_000 },
  });
  let suspended: AgentResult;
  try {
    suspended = await suspendVia(kernel.runTask('write a plan'), decide);
  } finally {
    await kernel.close();
  }
  const { sessionId } = suspended;
  const { requestId, resumeToken } = suspended.pendingRequests![0]!;
  const second = await AttestKernel.create({
    workspaceRoot: root,
    storage: new JsonlStorage(join(root, 'sessions')),
    model: { name: 'finish', generate: async () => ({ text: 'done' }) },
    approvals: { name: 'host', permitsEverything: false, decide },
    sandbox: { name: 'passthrough', check: async () => ({ allowed: true, reason: undefined, category: 'path' as const }) },
    workbench: false,
    maxSteps: 3,
    config: { approvalSuspend: true, approvalResumeTtlMs: 60_000 },
  });
  try {
    const result = await second.resumeSuspended(sessionId, [{ requestId, resumeToken, action: 'approve' }]);
    expect(result.interrupted).not.toBe(true);
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'turn_resumed' }));
  } finally {
    await second.close();
  }
});
