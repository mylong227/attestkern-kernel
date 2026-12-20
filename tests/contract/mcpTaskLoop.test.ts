import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { beforeEach, describe, expect, it } from 'vitest';
import { McpMrtrResumeBridge, McpTaskLoop } from '../../src/protocolsPublic.ts';
import { AttestError } from '../../src/contracts/public.ts';
import type { McpTaskRecord, McpInputRequest } from '../../src/contracts/public.ts';

/** R4'：Tasks 驱动循环 + MRTR↔R1 桥契约。 */
describe('McpTaskLoop', () => {
  it('更新只确认且旧输入快照暂未消失时，同一回答只提交一次', async () => {
    let gets = 0; let updates = 0; let prompts = 0;
    const result = await McpTaskLoop.waitForTerminal({
      get: async () => ++gets < 3 ? { taskId: 'ack', status: 'input_required', inputRequests: { answer: {} } } : { taskId: 'ack', status: 'completed' },
      onInputRequired: async () => { prompts += 1; return { answer: 'yes' }; },
      update: async () => { updates += 1; return undefined; },
    }, 'ack', { minPollMs: 1, maxWaitMs: 2000 });
    expect(result.status).toBe('completed'); expect(prompts).toBe(1); expect(updates).toBe(1); expect(gets).toBe(3);
  });
  it.each(['get', 'input', 'update'] as const)('maxWaitMs 覆盖悬挂的 %s，不能等到外部取消才退出', async (phase) => {
    const never = (): Promise<never> => new Promise(() => {});
    await expect(McpTaskLoop.waitForTerminal({
      get: () => phase === 'get' ? never() : Promise.resolve({ taskId: 'deadline', status: 'input_required' }),
      onInputRequired: () => phase === 'input' ? never() : Promise.resolve({}),
      update: () => never(),
    }, 'deadline', { maxWaitMs: 20 })).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
  it('空更新快照按轮询间隔重查，不能睡到整个 deadline', async () => {
    let gets = 0;
    const task = await McpTaskLoop.waitForTerminal({
      get: async () => ({ taskId: 'refresh', status: ++gets === 1 ? 'input_required' : 'completed' }),
      onInputRequired: async () => ({}), update: async () => undefined,
    }, 'refresh', { minPollMs: 1, maxWaitMs: 1000 });
    expect(task.status).toBe('completed'); expect(gets).toBe(2);
  });
  it('回答期间取消后不得发送 tasks/update 或返回 completed', async () => {
    const controller = new AbortController(); let updates = 0;
    await expect(McpTaskLoop.waitForTerminal({
      get: async () => ({ taskId: 'cancel-input', status: 'input_required' }),
      onInputRequired: async () => { controller.abort('stop-input'); return {}; },
      update: async () => { updates += 1; return { taskId: 'cancel-input', status: 'completed' }; },
    }, 'cancel-input', { signal: controller.signal })).rejects.toThrow(/取消/);
    expect(updates).toBe(0);
  });

  it('回答器不处理信号时取消仍立即释放等待', async () => {
    const controller = new AbortController(); let entered: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => { entered = resolve; });
    const waiting = McpTaskLoop.waitForTerminal({
      get: async () => ({ taskId: 'pending-input', status: 'input_required' }),
      onInputRequired: () => { entered?.(); return new Promise<never>(() => {}); },
      update: async () => { throw new Error('取消后不应回填'); },
    }, 'pending-input', { signal: controller.signal });
    await ready; controller.abort('stop-pending');
    await expect(waiting).rejects.toThrow(/取消/);
  });

  it('获取终态期间取消不得返回成功', async () => {
    const controller = new AbortController();
    await expect(McpTaskLoop.waitForTerminal({
      get: async () => { controller.abort('stop-get'); return { taskId: 'cancel-get', status: 'completed' }; },
    }, 'cancel-get', { signal: controller.signal })).rejects.toThrow(/取消/);
  });

  it('取消信号传给在途 tasks/get 与 tasks/update，而不只做本地 Promise.race', async () => {
    const controller = new AbortController();
    let updateSignal: AbortSignal | undefined;
    let getSignal: AbortSignal | undefined;
    const waiting = McpTaskLoop.waitForTerminal({
      get: async (_id, signal) => {
        getSignal = signal;
        return { taskId: 'signal', status: 'input_required', inputRequests: { q: {} } };
      },
      onInputRequired: async () => ({ q: 'yes' }),
      update: (_id, _input, signal) => new Promise((_resolve, reject) => {
        updateSignal = signal;
        signal?.addEventListener('abort', () => reject(new Error('transport aborted')), { once: true });
      }),
    }, 'signal', { signal: controller.signal, minPollMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort('user');
    await expect(waiting).rejects.toThrow(/取消/u);
    expect(getSignal?.aborted).toBe(true);
    expect(updateSignal?.aborted).toBe(true);
  });
  it('task_input 复用 PendingRequest 与令牌校验，响应经 tasks/update 回填', async () => {
    let responses: unknown;
    const task = await McpTaskLoop.waitForTerminal({ get: async () => record('input_required', 1), update: async (_id, input) => { responses = input; return record('completed', 1); } }, 't1', {
      pending: testHost.pending, onPendingRequest: async (pending) => { expect(pending.kind).toBe('task_input'); return { requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'override', overrideArgs: { answer: 'yes' } }; },
    });
    expect(task.status).toBe('completed'); expect(responses).toEqual({ answer: 'yes' });
  });
  let calls = 0;
  let slowCalls = 0;
  const record = (status: McpTaskRecord['status'], pollIntervalMs?: number): McpTaskRecord => ({
    taskId: 't1',
    status,
    ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
  });

  beforeEach(() => {
    calls = 0;
    slowCalls = 0;
  });

  it('working → completed 轮询到终态', async () => {
    const states: McpTaskRecord[] = [record('working', 1), record('working', 1), record('completed')];
    let cursor = 0;
    const task = await McpTaskLoop.waitForTerminal(
      { get: async () => states[cursor++] ?? states[cursor - 1]! },
      't1',
      { minPollMs: 1, maxWaitMs: 2_000 },
    );
    expect(task.status).toBe('completed');
  });

  it('input_required → update 回填 → completed', async () => {
    const states: McpTaskRecord[] = [
      record('working', 1),
      { ...record('input_required'), inputRequests: { q1: {} } },
      record('completed'),
    ];
    let cursor = 0;
    let updated = false;
    const task = await McpTaskLoop.waitForTerminal(
      {
        get: async () => states[cursor++] ?? states[cursor - 1]!,
        update: async (_id, responses) => {
          updated = true;
          expect(responses).toEqual({ answer: 42 });
          return states[states.length - 1]!;
        },
        onInputRequired: async () => ({ answer: 42 }),
      },
      't1',
      { minPollMs: 1, maxWaitMs: 2_000 },
    );
    expect(updated).toBe(true);
    expect(task.status).toBe('completed');
  });

  it('任务消失 fail-closed（NOT_FOUND）', async () => {
    await expect(
      McpTaskLoop.waitForTerminal({ get: async () => undefined }, 'gone', { minPollMs: 1 }),
    ).rejects.toThrow(AttestError);
  });

  it('超限抛 TIMEOUT；abort 即止', async () => {
    await expect(
      McpTaskLoop.waitForTerminal(
        { get: async () => record('working', 1) },
        't1',
        { minPollMs: 1, maxWaitMs: 30 },
      ),
    ).rejects.toThrow(AttestError);
    const controller = new AbortController();
    controller.abort();
    await expect(
      McpTaskLoop.waitForTerminal(
        { get: async () => record('working', 1_000) },
        't1',
        { minPollMs: 1, signal: controller.signal },
      ),
    ).rejects.toThrow(/取消/);
  });

  it('failed/cancelled 也是终态', () => {
    expect(McpTaskLoop.isTerminal('failed')).toBe(true);
    expect(McpTaskLoop.isTerminal('cancelled')).toBe(true);
    expect(McpTaskLoop.isTerminal('working')).toBe(false);
    expect(McpTaskLoop.isTerminal('input_required')).toBe(false);
  });

  it('sleep 中的 abort 沿内核取消类型传播', async () => {
    const controller = new AbortController();
    const pending = McpTaskLoop.waitForTerminal(
      { get: async () => record('working', 5_000) },
      't1',
      { minPollMs: 1, signal: controller.signal, maxWaitMs: 30_000 },
    );
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'CancelledError' });
  });

  it('input_required 但未注入 update/onInputRequired：按普通轮询继续到超限', async () => {
    const states: McpTaskRecord[] = [
      record('working', 1),
      { ...record('input_required'), inputRequests: { q: {} } },
      record('completed'),
    ];
    let cursor = 0;
    const task = await McpTaskLoop.waitForTerminal(
      { get: async () => states[cursor++] ?? states[cursor - 1]! },
      't1',
      { minPollMs: 1, maxWaitMs: 2_000 },
    );
    expect(task.status).toBe('completed');
  });

  it('缺省 maxWaitMs/minPollMs（?? 默认分支）', async () => {
    const task = await McpTaskLoop.waitForTerminal(
      { get: async () => record('completed') },
      't1',
      {},
    );
    expect(task.status).toBe('completed');
  });

  it('update 返回 undefined 时保留上一次快照继续轮询（get 后续返回终态）', async () => {
    const states: McpTaskRecord[] = [
      record('working', 1),
      { ...record('input_required'), inputRequests: {} },
      record('completed'),
    ];
    let cursor = 0;
    let sawUndefined = false;
    const task = await McpTaskLoop.waitForTerminal(
      {
        get: async () => states[cursor++] ?? states[cursor - 1]!,
        update: async () => {
          sawUndefined = true;
          return undefined;
        },
        onInputRequired: async () => ({ a: 1 }),
      },
      't1',
      { minPollMs: 1, maxWaitMs: 2_000 },
    );
    expect(sawUndefined).toBe(true);
    expect(task.status).toBe('completed');
  });

  it('有无 reason 的 abort 均沿内核取消类型传播', async () => {
    const controller = new AbortController();
    controller.abort(); // 无 reason
    await expect(
      McpTaskLoop.waitForTerminal(
        { get: async () => record('working', 5_000) },
        't1',
        { minPollMs: 1, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'CancelledError' });
    // 显式 reason 同样保留取消语义。
    const controller2 = new AbortController();
    controller2.abort('宿主主动取消');
    await expect(
      McpTaskLoop.waitForTerminal(
        { get: async () => record('working', 5_000) },
        't1',
        { minPollMs: 1, signal: controller2.signal },
      ),
    ).rejects.toMatchObject({ name: 'CancelledError' });
  });

  it('signal 存在且 sleep 自然到期（removeEventListener 分支）', async () => {
    const controller = new AbortController();
    const task = await McpTaskLoop.waitForTerminal(
      {
        get: async () => (slowCalls++ === 0 ? record('working', 1) : record('completed')),
      },
      't1',
      { minPollMs: 1, signal: controller.signal },
    );
    expect(task.status).toBe('completed');
    expect(controller.signal.aborted).toBe(false);
  });

  it('sleep 到期路径不触 signal（signal 缺省分支）', async () => {
    const task = await McpTaskLoop.waitForTerminal(
      {
        get: async () => (calls++ === 0 ? record('working', 1) : record('completed')),
      },
      't1',
      { minPollMs: 1 },
    );
    expect(task.status).toBe('completed');
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('onInputRequired 期间 abort 立即传播取消', async () => {
    const controller = new AbortController();
    const states: McpTaskRecord[] = [
      record('working', 1),
      { ...record('input_required'), inputRequests: {} },
      record('completed'),
    ];
    let cursor = 0;
    await expect(
      McpTaskLoop.waitForTerminal(
        {
          get: async () => states[cursor++] ?? states[cursor - 1]!,
          update: async () => record('working', 1),
          onInputRequired: async () => {
            controller.abort();
            return { a: 1 };
          },
        },
        't1',
        { minPollMs: 1, maxWaitMs: 5_000, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'CancelledError' });
  });

  it('input_required 快照缺 inputRequests 字段（?? {} else 分支）', async () => {
    const states: McpTaskRecord[] = [
      record('working', 1),
      { ...record('input_required') }, // 无 inputRequests
      record('completed'),
    ];
    let cursor = 0;
    let sawEmptyRequests = false;
    const task = await McpTaskLoop.waitForTerminal(
      {
        get: async () => states[cursor++] ?? states[cursor - 1]!,
        update: async (_id, responses) => {
          sawEmptyRequests = responses !== undefined;
          return states[states.length - 1]!;
        },
        onInputRequired: async () => ({ answered: true }),
      },
      't1',
      { minPollMs: 1, maxWaitMs: 2_000 },
    );
    expect(sawEmptyRequests).toBe(true);
    expect(task.status).toBe('completed');
  });

  it('非法 maxWaitMs 在启动计时器前 fail-closed', async () => {
    await expect(McpTaskLoop.waitForTerminal(
      { get: async () => record('completed') },
      't1',
      { maxWaitMs: -1 },
    )).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(McpTaskLoop.waitForTerminal(
      { get: async () => record('completed') },
      't1',
      { minPollMs: -1 },
    )).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('onPendingRequest 缺命令 / requestId 不符 / 非 override 均拒绝', async () => {
    const primitives = {
      get: async () => ({ ...record('input_required'), inputRequests: { q: {} } }),
      update: async () => record('completed'),
    };
    await expect(McpTaskLoop.waitForTerminal(primitives, 'task-input', {
      maxWaitMs: 50,
      pending: testHost.pending, onPendingRequest: async () => undefined as never,
    })).rejects.toMatchObject({ code: 'RESUME_INVALID' });
    await expect(McpTaskLoop.waitForTerminal(primitives, 'task-input', {
      maxWaitMs: 50,
      pending: testHost.pending, onPendingRequest: async (pending) => ({
        requestId: 'wrong', resumeToken: pending.resumeToken, action: 'override', overrideArgs: { q: 'a' },
      }),
    })).rejects.toMatchObject({ code: 'RESUME_INVALID' });
    await expect(McpTaskLoop.waitForTerminal(primitives, 'task-input', {
      maxWaitMs: 50,
      pending: testHost.pending, onPendingRequest: async (pending) => ({
        requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'deny',
      }),
    })).rejects.toMatchObject({ code: 'RESUME_INVALID' });
  });

  it('onInputRequired 返回非对象响应时仍提交 update，但不去重回答键', async () => {
    let responses: unknown;
    let updates = 0;
    const task = await McpTaskLoop.waitForTerminal({
      get: async () => ({ ...record('input_required'), inputRequests: { q: {} } }),
      onInputRequired: async () => 'yes',
      update: async (_id, input) => {
        updates += 1;
        responses = input;
        return record('completed');
      },
    }, 't-plain-response', { minPollMs: 1, maxWaitMs: 100 });
    assert.equal(task.status, 'completed');
    assert.equal(responses, 'yes');
    assert.equal(updates, 1);
  });

  it('轮询入口检查可捕获任务状态读取期间发生的取消', async () => {
    const controller = new AbortController();
    let statusReads = 0;
    const task: McpTaskRecord = {
      taskId: 'abort-between',
      get status(): McpTaskRecord['status'] {
        statusReads += 1;
        controller.abort('status-race');
        return 'working';
      },
    };
    await expect(McpTaskLoop.waitForTerminal(
      { get: async () => task },
      'abort-between',
      { signal: controller.signal, minPollMs: 1, maxWaitMs: 100 },
    )).rejects.toMatchObject({ name: 'CancelledError' });
    assert.equal(statusReads, 1);
  });
});

describe('McpMrtrResumeBridge', () => {
  const request = (id: string, prompt?: string): McpInputRequest =>
    ({ id, ...(prompt !== undefined ? { prompt } : {}), raw: {} });

  it.each([undefined, null, 'text', []])('格式错误的改答被拒绝（case %#）', async (overrideArgs) => {
    const bridge = new McpMrtrResumeBridge({ resolve: async (requests) => {
      const raw = requests[0]!.raw as { pendingRequest: { resumeToken: string } };
      return [{ id: 'q1', value: { action: 'override', resumeToken: raw.pendingRequest.resumeToken, overrideArgs } }];
    } }, testHost.resume, testHost.pending);
    await expect(bridge.resolve([request('q1')])).rejects.toMatchObject({ code: 'RESUME_INVALID' });
  });

  it('无回答器 fail-closed（NOT_CONFIGURED）', async () => {
    const bridge = new McpMrtrResumeBridge(undefined, testHost.resume, testHost.pending);
    await expect(bridge.resolve([request('q1')])).rejects.toThrow(AttestError);
  });

  it('普通回答原样透传；pendingRequest 随 raw 下发（含 token）', async () => {
    let seenToken: string | undefined;
    const bridge = new McpMrtrResumeBridge({
      resolve: async (requests) => {
        const raw = (requests[0]?.raw as { pendingRequest?: { resumeToken?: string; requestId?: string; kind?: string; target?: string } })?.pendingRequest;
        seenToken = raw?.resumeToken;
        expect(raw?.requestId).toBe('q1');
        expect(raw?.kind).toBe('question');
        expect(raw?.target).toBe(requests[0]!.prompt);
        return [
          // 三种透传形态：null / 数组 / 无 action 字段的对象
          { id: 'q1', value: 'plain' },
        ];
      },
    }, testHost.resume, testHost.pending);
    const responses = await bridge.resolve([request('q1', '允许调用?')]);
    expect(responses[0]).toEqual({ id: 'q1', value: 'plain' });
    expect(typeof seenToken).toBe('string');
  });

  it('透传分支：null / 数组 / 缺 action 字段的对象原样返回', async () => {
    const bridge = new McpMrtrResumeBridge({
      resolve: async () => [
        { id: 'q1', value: null },
        { id: 'q2', value: [1, 2] },
        { id: 'q3', value: { foo: 'bar' } },
        { id: 'q4', value: { action: 'approve' } }, // 缺 resumeToken → 透传
      ],
    }, testHost.resume, testHost.pending);
    const responses = await bridge.resolve([request('q1'), request('q2'), request('q3'), request('q4')]);
    expect(responses[0]?.value).toBeNull();
    expect(responses[1]?.value).toEqual([1, 2]);
    expect(responses[2]?.value).toEqual({ foo: 'bar' });
    expect(responses[3]?.value).toEqual({ action: 'approve' });
  });

  it('ResumeCommand 形状回答：approve→true / deny→false / override→参数；token 不符拒', async () => {
    const tokens = new Map<string, string>();
    const bridge = new McpMrtrResumeBridge({
      resolve: async (requests) => {
        for (const r of requests) {
          tokens.set(
            r.id,
            ((r.raw as { pendingRequest?: { resumeToken?: string } })?.pendingRequest?.resumeToken) ?? '',
          );
        }
        return [
          { id: 'q1', value: { action: 'approve', resumeToken: tokens.get('q1') } },
          { id: 'q2', value: { action: 'deny', resumeToken: tokens.get('q2') } },
          { id: 'q3', value: { action: 'override', resumeToken: tokens.get('q3'), overrideArgs: { city: 'Paris' } } },
        ];
      },
    }, testHost.resume, testHost.pending);
    const responses = await bridge.resolve([request('q1'), request('q2'), request('q3')]);
    expect(responses[0]?.value).toBe(true);
    expect(responses[1]?.value).toBe(false);
    expect(responses[2]?.value).toEqual({ city: 'Paris' });

    const forged = new McpMrtrResumeBridge({
      resolve: async (requests) => [{ id: requests[0]!.id, value: { action: 'approve', resumeToken: 'forged' } }],
    }, testHost.resume, testHost.pending);
    await expect(forged.resolve([request('q1')])).rejects.toThrow(AttestError);
  });

  it('无 prompt 请求：target 回落 request.id（?? else 分支）', async () => {
    let seenTarget: string | undefined;
    const bridge = new McpMrtrResumeBridge({
      resolve: async (requests) => {
        seenTarget = (requests[0]?.raw as { pendingRequest?: { target?: string } })?.pendingRequest?.target;
        return [{ id: requests[0]!.id, value: 'ok' }];
      },
    }, testHost.resume, testHost.pending);
    await bridge.resolve([request('bare')]);
    expect(seenTarget).toBe('bare');
  });
});
