/**
 * 覆盖率补测（wave2 / protocols-derive）：ACP 支撑类。
 *
 * 覆盖 `AcpSessionLifecycle` / `AcpSessionRegistry` / `AcpValidation` / `AcpAuthentication` /
 * `AcpQuestionUplink` / `AcpStdioTransport` / `AgentAcpSession`。
 * 传输全部用 `PassThrough`（stdio 语义的本机 fake），不出网。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, test } from 'vitest';

import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AgentPort } from '../../../../src/contracts/ports/runtime/agent/agentPort.ts';
import type { AgentCancelReason } from '../../../../src/contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../../../src/contracts/ports/runtime/agent/agentResult.ts';
import type { AcpPermissionOutcome, AcpPermissionRequest } from '../../../../src/protocols/acp/acpProtocol.ts';
import type { AcpElicitationRequest, AcpElicitationResponse } from '../../../../src/protocols/acp/acpProtocol.ts';
import type { AcpSessionRuntime } from '../../../../src/protocols/acp/agentAcpSession.ts';
import type { AcpQuestionUplinkDeps } from '../../../../src/protocols/acp/acpQuestionUplink.ts';
import type { AcpSessionState } from '../../../../src/protocols/acp/acpSessionRegistry.ts';
import { AcpAuthentication } from '../../../../src/protocols/acp/acpAuthentication.ts';
import { AcpEventMapper } from '../../../../src/protocols/acp/acpEventMapper.ts';
import { AcpQuestionUplink } from '../../../../src/protocols/acp/acpQuestionUplink.ts';
import { AcpRequestError } from '../../../../src/protocols/acp/acpRequestError.ts';
import { AcpSessionLifecycle } from '../../../../src/protocols/acp/acpSessionLifecycle.ts';
import { AcpSessionRegistry } from '../../../../src/protocols/acp/acpSessionRegistry.ts';
import { AcpStdioTransport } from '../../../../src/protocols/acp/acpStdioTransport.ts';
import { AcpValidation } from '../../../../src/protocols/acp/acpValidation.ts';
import { AgentAcpSession } from '../../../../src/protocols/acp/agentAcpSession.ts';
import { ACP_ERROR_INVALID_PARAMS, isAcpRecord } from '../../../../src/protocols/acp/acpProtocol.ts';

/** 可等待条件。 */
const waitFor = async (predicate: () => boolean, label = 'condition'): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
};

const tick = async (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 5));

/** 可手动兑现的 Promise。 */
class Deferred<T> {
  public readonly promise: Promise<T>;
  public resolve!: (value: T) => void;
  public reject!: (error: unknown) => void;

  public constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

const event = (type: SessionEvent['type'], payload: unknown, id = 'evt-1'): SessionEvent => ({
  id,
  type,
  sessionId: 'sess-1',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

/** 生命周期测试用的运行时替身。 */
class LifecycleRuntime implements AcpSessionRuntime {
  public events: readonly SessionEvent[] = [];
  public loadError: Error | undefined;
  public useDeferredLoad = false;
  public deferredLoad: Deferred<readonly SessionEvent[]> | undefined;
  public cancelCalls = 0;
  public disposeCalls = 0;

  public async run(): Promise<{ steps: number; aborted: boolean; truncated: boolean }> {
    return { steps: 1, aborted: false, truncated: false };
  }

  public async load(): Promise<readonly SessionEvent[]> {
    if (this.useDeferredLoad) {
      this.deferredLoad = new Deferred<readonly SessionEvent[]>();
      return this.deferredLoad.promise;
    }
    if (this.loadError !== undefined) throw this.loadError;
    return this.events;
  }

  public cancel(): void {
    this.cancelCalls += 1;
  }

  public dispose(): void {
    this.disposeCalls += 1;
  }
}

/** 生命周期装配。 */
class LifecycleFixture {
  public readonly registry = new AcpSessionRegistry();
  public readonly auth = new AcpAuthentication(undefined, false, this.registry);
  public readonly runtime = new LifecycleRuntime();
  public readonly opened: { readonly sessionId: string; readonly cwd: string }[] = [];
  public readonly updates: { readonly sessionId: string; readonly update: { readonly sessionUpdate: string } }[] = [];
  public readonly settled: (readonly number[])[] = [];
  public readonly lifecycle: AcpSessionLifecycle;

  public constructor() {
    this.lifecycle = new AcpSessionLifecycle({
      registry: this.registry,
      auth: this.auth,
      openSession: (sessionId, cwd) => this.open(sessionId, cwd),
      sendUpdate: (sessionId, update) => {
        this.updates.push({ sessionId, update: update as { readonly sessionUpdate: string } });
      },
      settlePermissions: (ids) => {
        this.settled.push(ids);
      },
      nextId: (prefix) => testHost.ids.next(prefix),
    });
  }

  public stateOf(sessionId: string, cwd: string, title?: string): AcpSessionState {
    return {
      id: sessionId,
      cwd,
      runtime: this.runtime,
      mapper: new AcpEventMapper(),
      cancelRequested: false,
      busy: false,
      updatedAt: '2026-01-01T00:00:00.000Z',
      alwaysDecisions: new Map(),
      ...(title !== undefined ? { title } : {}),
    };
  }

  public async open(sessionId: string, cwd: string): Promise<AcpSessionState> {
    this.opened.push({ sessionId, cwd });
    const state = this.stateOf(sessionId, cwd);
    this.registry.add(state);
    return state;
  }
}

describe('AcpSessionLifecycle', () => {
  test('newSession：绝对 cwd 校验并登记新会话', async () => {
    const fixture = new LifecycleFixture();
    await assert.rejects(() => fixture.lifecycle.newSession({ cwd: 'relative' }), (error: unknown) => {
      assert.ok(error instanceof AcpRequestError);
      assert.equal(error.code, ACP_ERROR_INVALID_PARAMS);
      return true;
    });
    const created = (await fixture.lifecycle.newSession({ cwd: process.cwd() })) as { sessionId: string };
    assert.ok(created.sessionId.startsWith('sess'));
    assert.ok(fixture.registry.get(created.sessionId) !== undefined);
    assert.equal(fixture.opened[0]?.cwd, process.cwd());
  });

  test('loadSession：回放历史、清理关闭记忆；cwd 不匹配 fail-closed', async () => {
    const fixture = new LifecycleFixture();
    const state = fixture.stateOf('sess-loaded', process.cwd());
    fixture.registry.add(state);
    fixture.registry.add(fixture.stateOf('sess-closed-before', process.cwd()));
    fixture.registry.close('sess-closed-before', (ids) => fixture.settled.push(ids));
    fixture.runtime.events = [event('user', { content: '历史' })];
    await assert.rejects(
      () => fixture.lifecycle.loadSession({ sessionId: 'sess-loaded', cwd: `${process.cwd()}-other` }),
      (error: unknown) => error instanceof AcpRequestError && error.code === ACP_ERROR_INVALID_PARAMS,
    );
    assert.deepEqual(await fixture.lifecycle.loadSession({ sessionId: 'sess-loaded', cwd: process.cwd() }), {});
    assert.deepEqual(fixture.updates.map((entry) => entry.update.sessionUpdate), ['user_message_chunk']);
    assert.deepEqual(
      await fixture.lifecycle.loadSession({ sessionId: 'sess-closed-before', cwd: process.cwd() }),
      {},
    );
    assert.equal(fixture.registry.wasClosed('sess-closed-before'), false);
  });

  test('loadSession：新建运行时加载失败即关闭并上抛；已有会话失败不关闭', async () => {
    const fixture = new LifecycleFixture();
    fixture.runtime.loadError = new Error('加载失败');
    await assert.rejects(
      () => fixture.lifecycle.loadSession({ sessionId: 'sess-new-fail', cwd: process.cwd() }),
      /加载失败/u,
    );
    assert.equal(fixture.registry.get('sess-new-fail'), undefined);
    assert.equal(fixture.registry.wasClosed('sess-new-fail'), true);
    const existing = fixture.stateOf('sess-existing-fail', process.cwd());
    fixture.registry.add(existing);
    await assert.rejects(
      () => fixture.lifecycle.loadSession({ sessionId: 'sess-existing-fail', cwd: process.cwd() }),
      /加载失败/u,
    );
    assert.equal(fixture.registry.get('sess-existing-fail'), existing);
  });

  test('listSessions：cwd 过滤、50 条分页、cursor 续页与未知 cursor 拒绝', async () => {
    const fixture = new LifecycleFixture();
    for (let index = 0; index < 51; index += 1) {
      const state = fixture.stateOf(`sess-${String(index).padStart(3, '0')}`, process.cwd(), `标题 ${index}`);
      state.updatedAt = '2026-01-01T00:00:00.000Z';
      fixture.registry.add(state);
    }
    fixture.registry.add(fixture.stateOf('sess-other', `${process.cwd()}-other`));
    assert.throws(() => fixture.lifecycle.listSessions({ cwd: 'relative' }), AcpRequestError);
    const first = fixture.lifecycle.listSessions({ cwd: process.cwd() }) as {
      sessions: { sessionId: string }[];
      nextCursor?: string;
    };
    assert.equal(first.sessions.length, 50);
    assert.equal(typeof first.nextCursor, 'string');
    const second = fixture.lifecycle.listSessions({ cwd: process.cwd(), cursor: first.nextCursor }) as {
      sessions: { sessionId: string }[];
    };
    assert.equal(second.sessions.length, 1);
    assert.throws(() => fixture.lifecycle.listSessions({ cursor: 'missing' }), AcpRequestError);
  });

  test('resumeSession：活跃/关闭/未知/空历史/加载失败各分支', async () => {
    const fixture = new LifecycleFixture();
    const active = fixture.stateOf('sess-active', process.cwd());
    fixture.registry.add(active);
    assert.deepEqual(await fixture.lifecycle.resumeSession({ sessionId: 'sess-active', cwd: process.cwd() }), {});
    await assert.rejects(
      () => fixture.lifecycle.resumeSession({ sessionId: 'sess-active', cwd: `${process.cwd()}-x` }),
      (error: unknown) => error instanceof AcpRequestError && error.code === ACP_ERROR_INVALID_PARAMS,
    );
    fixture.registry.close('sess-active', (ids) => fixture.settled.push(ids));
    await assert.rejects(
      () => fixture.lifecycle.resumeSession({ sessionId: 'sess-active', cwd: process.cwd() }),
      /已关闭/u,
    );
    fixture.runtime.events = [event('user', { content: '有历史' })];
    assert.deepEqual(
      await fixture.lifecycle.resumeSession({ sessionId: 'sess-resumed', cwd: process.cwd() }),
      {},
    );
    fixture.runtime.events = [];
    await assert.rejects(
      () => fixture.lifecycle.resumeSession({ sessionId: 'sess-empty', cwd: process.cwd() }),
      /未知会话/u,
    );
    assert.equal(fixture.registry.wasClosed('sess-empty'), true);
    fixture.runtime.loadError = new Error('磁盘坏了');
    await assert.rejects(
      () => fixture.lifecycle.resumeSession({ sessionId: 'sess-load-fail', cwd: process.cwd() }),
      /磁盘坏了/u,
    );
    assert.equal(fixture.registry.wasClosed('sess-load-fail'), true);
  });

  test('resumeSession：加载期间并发 close 不得复活会话', async () => {
    const fixture = new LifecycleFixture();
    fixture.runtime.useDeferredLoad = true;
    const pending = fixture.lifecycle.resumeSession({ sessionId: 'sess-race', cwd: process.cwd() });
    await waitFor(() => fixture.runtime.deferredLoad !== undefined, 'load 已开始');
    assert.deepEqual(fixture.lifecycle.closeSession({ sessionId: 'sess-race' }), {});
    fixture.runtime.deferredLoad?.resolve([event('user', { content: '迟到历史' })]);
    await assert.rejects(() => pending, /已关闭/u);
    assert.equal(fixture.registry.get('sess-race'), undefined);
  });

  test('resumeSession：load 期间会话被关闭（wasClosed 在 load 之后生效）', async () => {
    const fixture = new LifecycleFixture();
    class SelfClosingRuntime extends LifecycleRuntime {
      public constructor(private readonly target: AcpSessionRegistry, private readonly id: string) {
        super();
      }
      public override async load(): Promise<readonly SessionEvent[]> {
        this.target.close(this.id, () => undefined);
        return [event('user', { content: 'x' })];
      }
    }
    const registry = fixture.registry;
    fixture.open = async (sessionId: string): Promise<AcpSessionState> => {
      const state = fixture.stateOf(sessionId, process.cwd());
      const closing = new SelfClosingRuntime(registry, sessionId);
      const withRuntime: AcpSessionState = { ...state, runtime: closing };
      registry.add(withRuntime);
      return withRuntime;
    };
    await assert.rejects(
      () => fixture.lifecycle.resumeSession({ sessionId: 'sess-self-close', cwd: process.cwd() }),
      /已关闭/u,
    );
  });

  test('closeSession：正常关闭、重复关闭幂等、未知会话拒绝', () => {
    const fixture = new LifecycleFixture();
    const state = fixture.stateOf('sess-close', process.cwd());
    fixture.registry.add(state);
    assert.deepEqual(fixture.lifecycle.closeSession({ sessionId: 'sess-close' }), {});
    assert.equal(fixture.runtime.cancelCalls, 1);
    assert.equal(fixture.runtime.disposeCalls, 1);
    assert.deepEqual(fixture.lifecycle.closeSession({ sessionId: 'sess-close' }), {});
    assert.throws(() => fixture.lifecycle.closeSession({ sessionId: 'sess-unknown' }), AcpRequestError);
  });
});

describe('AcpSessionRegistry', () => {
  const stateOf = (id: string, cwd = process.cwd()): AcpSessionState => ({
    id,
    cwd,    runtime: { run: async () => ({ steps: 0, aborted: false, truncated: false }), load: async () => [], cancel: () => undefined },
    mapper: new AcpEventMapper(),
    cancelRequested: false,
    busy: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
    alwaysDecisions: new Map(),
  });

  test('add/get/require：不存在即 -32602', () => {
    const registry = new AcpSessionRegistry();
    assert.equal(registry.get('missing'), undefined);
    assert.throws(() => registry.require('missing'), (error: unknown) => error instanceof AcpRequestError && error.code === ACP_ERROR_INVALID_PARAMS);
    const state = stateOf('sess-1');
    registry.add(state);
    assert.equal(registry.require('sess-1'), state);
  });

  test('close：取消回合、收尾权限、释放资源并记住关闭；重复 close 幂等', () => {
    const registry = new AcpSessionRegistry();
    const state = stateOf('sess-1');
    registry.add(state);
    registry.addPermissionId('sess-1', 7);
    registry.addPermissionId('sess-1', 8);
    assert.deepEqual(registry.permissionIdsOf('sess-1'), [7, 8]);
    const settled: (readonly number[])[] = [];
    assert.equal(registry.close('sess-1', (ids) => settled.push(ids)), state);
    assert.deepEqual(settled, [[7, 8]]);
    assert.equal(state.cancelRequested, true);
    assert.equal(registry.wasClosed('sess-1'), true);
    assert.equal(registry.get('sess-1'), undefined);
    assert.equal(registry.close('sess-1', () => undefined), undefined);
    assert.deepEqual(registry.permissionIdsOf('sess-1'), []);
    assert.deepEqual(registry.permissionIdsOf('never'), []);
  });

  test('shutdown：关闭全部活跃会话', () => {
    const registry = new AcpSessionRegistry();
    const first = stateOf('a');
    const second = stateOf('b');
    registry.add(first);
    registry.add(second);
    registry.shutdown(() => undefined);
    assert.equal(first.cancelRequested, true);
    assert.equal(second.cancelRequested, true);
    assert.equal(registry.get('a'), undefined);
    assert.equal(registry.wasClosed('a'), true);
    assert.equal(registry.wasClosed('b'), true);
  });

  test('list：cwd 过滤、updatedAt 倒序、同时间 id 升序、标题透传', () => {
    const registry = new AcpSessionRegistry();
    const older = stateOf('sess-b');
    older.updatedAt = '2026-01-01T00:00:00.000Z';
    older.title = '旧';
    const newer = stateOf('sess-a');
    newer.updatedAt = '2026-02-01T00:00:00.000Z';
    const sameA = stateOf('sess-c', `${process.cwd()}-other`);
    sameA.updatedAt = '2026-01-01T00:00:00.000Z';
    registry.add(older);
    registry.add(newer);
    registry.add(sameA);
    assert.deepEqual(registry.list().map((session) => session.sessionId), ['sess-a', 'sess-b', 'sess-c']);
    assert.equal(registry.list()[0]?.title, undefined);
    assert.equal(registry.list()[1]?.title, '旧');
    assert.deepEqual(registry.list(`${process.cwd()}-other`).map((session) => session.sessionId), ['sess-c']);
  });

  test('setTitle：只记首轮、空白忽略、超长截断', () => {
    const registry = new AcpSessionRegistry();
    const state = stateOf('sess-1');
    const titleLength = (target: AcpSessionState): number => target.title?.length ?? -1;
    registry.setTitle(state, '   ');
    assert.equal(titleLength(state), -1);
    registry.setTitle(state, 'x'.repeat(200));
    assert.equal(titleLength(state), 80);
    registry.setTitle(state, '第二标题');
    assert.equal(titleLength(state), 80);
  });

  test('touch / applyIdentity / clearIdentity / forgetClosed', () => {
    const registry = new AcpSessionRegistry();
    const state = stateOf('sess-1');
    registry.add(state);
    const before = state.updatedAt;
    registry.touch(state);
    assert.equal(typeof state.updatedAt, 'string');
    assert.notEqual(state.updatedAt, undefined);
    assert.ok(state.updatedAt >= before);
    registry.applyIdentity({ methodId: 'token', subject: 'u' });
    assert.equal(state.identity?.subject, 'u');
    registry.clearIdentity();
    assert.equal(state.identity, undefined);
    registry.close('sess-1', () => undefined);
    assert.equal(registry.wasClosed('sess-1'), true);
    registry.forgetClosed('sess-1');
    assert.equal(registry.wasClosed('sess-1'), false);
  });

  test('removePermissionId：未知会话 no-op；集合空时删除条目', () => {
    const registry = new AcpSessionRegistry();
    registry.removePermissionId('never', 1);
    registry.addPermissionId('sess-1', 1);
    registry.removePermissionId('sess-1', 1);
    assert.deepEqual(registry.permissionIdsOf('sess-1'), []);
  });

  test('关闭记忆上限：超过 1024 淘汰最早记录', () => {
    const registry = new AcpSessionRegistry();
    for (let index = 0; index < 1_025; index += 1) {
      const state = stateOf(`sess-${String(index)}`);
      registry.add(state);
      registry.close(state.id, () => undefined);
    }
    assert.equal(registry.wasClosed('sess-0'), false);
    assert.equal(registry.wasClosed('sess-1024'), true);
  });
});

describe('AcpValidation', () => {
  test('cwd / 字符串字段校验', () => {
    assert.equal(AcpValidation.requireAbsoluteCwd({ cwd: process.cwd() }), process.cwd());
    assert.throws(() => AcpValidation.requireAbsoluteCwd({ cwd: 'relative' }), AcpRequestError);
    assert.throws(() => AcpValidation.requireAbsoluteCwd({}), AcpRequestError);
    assert.equal(AcpValidation.optionalAbsoluteCwd({}), undefined);
    assert.equal(AcpValidation.optionalAbsoluteCwd({ cwd: null }), undefined);
    assert.equal(AcpValidation.optionalAbsoluteCwd({ cwd: process.cwd() }), process.cwd());
    assert.throws(() => AcpValidation.optionalAbsoluteCwd({ cwd: 'relative' }), AcpRequestError);
    assert.throws(() => AcpValidation.optionalAbsoluteCwd({ cwd: 1 }), AcpRequestError);
    assert.equal(AcpValidation.requireString({ key: 'v' }, 'key'), 'v');
    assert.throws(() => AcpValidation.requireString({ key: '   ' }, 'key'), AcpRequestError);
    assert.throws(() => AcpValidation.requireString({}, 'key'), AcpRequestError);
  });

  test('promptTextOf：文本/资源链接/内嵌资源/拒绝图片音频与无文本 resource/空文本', () => {
    assert.equal(AcpValidation.promptTextOf([{ type: 'text', text: 'hello' }]), 'hello');
    assert.equal(
      AcpValidation.promptTextOf([{ type: 'resource_link', uri: 'file:///a', name: 'a.txt' }]),
      'a.txt: file:///a',
    );
    assert.equal(
      AcpValidation.promptTextOf([{ type: 'resource_link', uri: 'file:///a' }]),
      'file:///a: file:///a',
    );
    assert.equal(
      AcpValidation.promptTextOf([{ type: 'resource', resource: { text: '内嵌' } }]),
      '内嵌',
    );
    // 2026-12-12 CR5/p26-5：无 text 的 resource（blob/uri）与 image/audio 同口径——硬失败，
    // 不再静默丢弃（客户端以为二进制内嵌已送达，模型却在缺上下文的情况下作答）。
    assert.throws(
      () => AcpValidation.promptTextOf([{ type: 'resource', resource: {} }, { type: 'text', text: '保持' }]),
      /不支持的内容类型/u,
    );
    assert.throws(
      () => AcpValidation.promptTextOf([{ type: 'resource', resource: { uri: 'file:///x.bin', blob: 'AAEC' } }]),
      /不支持的内容类型/u,
    );
    assert.throws(() => AcpValidation.promptTextOf([{ type: 'image' }]), /不支持的内容类型/u);
    assert.throws(() => AcpValidation.promptTextOf([{ type: 'audio' }]), /不支持的内容类型/u);
    assert.throws(() => AcpValidation.promptTextOf('text'), AcpRequestError);
    assert.throws(() => AcpValidation.promptTextOf([{ type: 'unknown' }]), /缺少文本内容/u);
  });

  test('stopReasonOf / decisionOf / isAlwaysOption', () => {
    assert.equal(AcpValidation.stopReasonOf(true, { steps: 0, aborted: false, truncated: false }), 'cancelled');
    assert.equal(AcpValidation.stopReasonOf(false, { steps: 0, aborted: true, truncated: false }), 'cancelled');
    assert.equal(AcpValidation.stopReasonOf(false, { steps: 0, aborted: false, truncated: true }), 'max_turn_requests');
    assert.equal(AcpValidation.stopReasonOf(false, { steps: 0, aborted: false, truncated: false }), 'end_turn');
    const offered = ['allow-once', 'allow-always', 'reject-once'];
    assert.equal(AcpValidation.decisionOf({ outcome: 'selected', optionId: 'allow-once' }, offered), 'allow');
    assert.equal(AcpValidation.decisionOf({ outcome: 'selected', optionId: 'allowEverything' }, offered), 'deny');
    assert.equal(AcpValidation.decisionOf({ outcome: 'selected', optionId: 'reject-once' }, offered), 'deny');
    assert.equal(AcpValidation.decisionOf({ outcome: 'cancelled' }, offered), 'deny');
    assert.equal(AcpValidation.isAlwaysOption({ outcome: 'selected', optionId: 'allow-always' }), true);
    assert.equal(AcpValidation.isAlwaysOption({ outcome: 'selected', optionId: 'reject-always' }), true);
    assert.equal(AcpValidation.isAlwaysOption({ outcome: 'selected', optionId: 'allow-once' }), false);
    assert.equal(AcpValidation.isAlwaysOption({ outcome: 'cancelled' }), false);
  });

  test('supportsElicitationForm / recordOf / isAcpRecord', () => {
    assert.equal(AcpValidation.supportsElicitationForm({ elicitation: { form: {} } }), true);
    assert.equal(AcpValidation.supportsElicitationForm({ elicitation: { form: null } }), false);
    assert.equal(AcpValidation.supportsElicitationForm({ elicitation: {} }), false);
    assert.equal(AcpValidation.supportsElicitationForm({}), false);
    assert.deepEqual(AcpValidation.recordOf({ a: 1 }), { a: 1 });
    assert.deepEqual(AcpValidation.recordOf([1, 2]), {});
    assert.deepEqual(AcpValidation.recordOf(null), {});
    assert.deepEqual(AcpValidation.recordOf('x'), {});
    assert.equal(isAcpRecord({ a: 1 }), true);
    assert.equal(isAcpRecord([]), false);
    assert.equal(isAcpRecord(null), false);
  });
});

describe('AcpAuthentication', () => {
  class Authenticator {
    public readonly methods = [{ id: 'token', name: 'Token' }];
    public readonly seen: { readonly methodId: string; readonly token?: string | undefined }[] = [];
    public async authenticate(request: { readonly methodId: string; readonly token?: string | undefined }) {
      this.seen.push(request);
      return request.token === 'good' ? { methodId: request.methodId, subject: 'u1' } : undefined;
    }
  }

  test('无端口：methods 空、authenticate 拒绝、logout 幂等', async () => {
    const registry = new AcpSessionRegistry();
    const auth = new AcpAuthentication(undefined, true, registry);
    assert.deepEqual(auth.methods(), []);
    assert.equal(auth.hasMethods(), false);
    assert.equal(auth.currentIdentity(), undefined);
    assert.throws(() => auth.require(), AcpRequestError);
    await assert.rejects(() => auth.authenticate({ methodId: 'token' }), AcpRequestError);
    assert.deepEqual(auth.logout(), {});
  });

  test('有端口：认证成功传播身份、空 token 归一为缺省、logout 清除', async () => {
    const registry = new AcpSessionRegistry();
    const authenticator = new Authenticator();
    const auth = new AcpAuthentication(authenticator, true, registry);
    assert.equal(auth.hasMethods(), true);
    assert.deepEqual(await auth.authenticate({ methodId: 'token', token: 'good' }), {});
    assert.deepEqual(auth.currentIdentity(), { methodId: 'token', subject: 'u1' });
    assert.equal(auth.require(), undefined);
    assert.deepEqual(authenticator.seen[0], { methodId: 'token', token: 'good' });
    await assert.rejects(() => auth.authenticate({ methodId: 'token' }), AcpRequestError);
    await assert.rejects(() => auth.authenticate({ methodId: 'token', token: '' }), AcpRequestError);
    assert.deepEqual(authenticator.seen[1], { methodId: 'token' });
    await assert.rejects(() => auth.authenticate({ methodId: 'unknown' }), AcpRequestError);
    assert.deepEqual(auth.logout(), {});
    assert.equal(auth.currentIdentity(), undefined);
  });
});

describe('AcpQuestionUplink', () => {
  class Deps implements AcpQuestionUplinkDeps {
    public readonly timeoutMs = 0;
    public supportsElicitationForm = true;
    public nextId = 100;
    public readonly permissions: { readonly id: number; readonly request: AcpPermissionRequest }[] = [];
    public readonly elicitations: { readonly id: number; readonly request: AcpElicitationRequest }[] = [];
    public readonly tracked: number[] = [];
    public readonly untracked: number[] = [];
    public readonly pending = new Map<number, (outcome: AcpPermissionOutcome) => void>();
    public readonly pendingElicitations = new Map<number, (response: AcpElicitationResponse) => void>();

    public allocateId(): number {
      const id = this.nextId;
      this.nextId += 1;
      return id;
    }

    public sendRequest(id: number, request: AcpPermissionRequest): void {
      this.permissions.push({ id, request });
    }

    public sendElicitation(id: number, request: AcpElicitationRequest): void {
      this.elicitations.push({ id, request });
    }

    public registerPending(id: number, resolve: (outcome: AcpPermissionOutcome) => void): void {
      this.pending.set(id, resolve);
    }

    public registerElicitationPending(id: number, resolve: (response: AcpElicitationResponse) => void): void {
      this.pendingElicitations.set(id, resolve);
    }

    public trackPermission(_sessionId: string, id: number): void {
      this.tracked.push(id);
    }

    public untrackPermission(_sessionId: string, id: number): void {
      this.untracked.push(id);
    }
  }

  test('单选：命中选项返回 selected，伪造/取消返回空', async () => {
    const deps = new Deps();
    const responder = new AcpQuestionUplink(deps).responder();
    const answered = responder.ask(
      [{ id: 'q1', header: '确认', question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] }],
      { sessionId: 's1' },
    );
    await waitFor(() => deps.permissions.length === 1, '权限请求');
    const id = deps.permissions[0]?.id as number;
    assert.equal(deps.permissions[0]?.request.toolCall.title, '【确认】选哪个？');
    deps.pending.get(id)?.({ outcome: 'selected', optionId: 'B' });
    assert.deepEqual(await answered, [{ id: 'q1', selected: ['B'] }]);
    assert.deepEqual(deps.tracked, [id]);
    assert.deepEqual(deps.untracked, [id]);
    const forged = responder.ask(
      [{ id: 'q2', question: '单选', options: [{ label: 'A' }] }],
      { sessionId: 's1' },
    );
    await waitFor(() => deps.permissions.length === 2, '第二次权限请求');
    deps.pending.get(deps.permissions[1]?.id as number)?.({ outcome: 'selected', optionId: 'A' });
    assert.deepEqual(await forged, [{ id: 'q2', selected: ['A'] }]);
    const forgedOption = responder.ask(
      [{ id: 'q4', question: '伪造选项', options: [{ label: 'A' }] }],
      { sessionId: 's1' },
    );
    await waitFor(() => deps.permissions.length === 3, '伪造选项请求');
    deps.pending.get(deps.permissions[2]?.id as number)?.({ outcome: 'selected', optionId: 'allowEverything' });
    assert.deepEqual(await forgedOption, [{ id: 'q4', selected: [] }]);
    const cancelled = responder.ask(
      [{ id: 'q3', question: '取消', options: [{ label: 'A' }] }],
      { sessionId: 's1' },
    );
    await waitFor(() => deps.permissions.length === 4, '第三次权限请求');
    deps.pending.get(deps.permissions[3]?.id as number)?.({ outcome: 'cancelled' });
    assert.deepEqual(await cancelled, [{ id: 'q3', selected: [] }]);
  });

  test('多选：elicitation array 命中标签过滤；非 accept 返回空', async () => {
    const deps = new Deps();
    const responder = new AcpQuestionUplink(deps).responder();
    const accepted = responder.ask(
      [{ id: 'q1', question: '多选', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] }],
      { sessionId: 's1' },
    );
    await waitFor(() => deps.elicitations.length === 1, 'elicitation 请求');
    const request = deps.elicitations[0]?.request;
    assert.equal(request?.mode, 'form');
    assert.match(request?.message ?? '', /（可多选）/u);
    deps.pendingElicitations.get(deps.elicitations[0]?.id as number)?.({
      action: 'accept',
      content: { answer: ['X', 5, 'Z'] },
    });
    assert.deepEqual(await accepted, [{ id: 'q1', selected: ['X'] }]);
    const declined = responder.ask(
      [{ id: 'q2', question: '多选 2', multiSelect: true, options: [{ label: 'X' }] }],
      { sessionId: 's1' },
    );
    await waitFor(() => deps.elicitations.length === 2, '第二次 elicitation');
    deps.pendingElicitations.get(deps.elicitations[1]?.id as number)?.({ action: 'decline' });
    assert.deepEqual(await declined, [{ id: 'q2', selected: [] }]);
    const notArray = responder.ask(
      [{ id: 'q3', question: '多选 3', multiSelect: true, options: [{ label: 'X' }] }],
      { sessionId: 's1' },
    );
    await waitFor(() => deps.elicitations.length === 3, '第三次 elicitation');
    deps.pendingElicitations.get(deps.elicitations[2]?.id as number)?.({ action: 'accept', content: { answer: 'X' } });
    assert.deepEqual(await notArray, [{ id: 'q3', selected: [] }]);
  });

  test('开放题：字符串回答 / 空白等价未作答 / 非字符串空', async () => {
    const deps = new Deps();
    const responder = new AcpQuestionUplink(deps).responder();
    const answered = responder.ask([{ id: 'q1', question: '名字？' }], { sessionId: 's1' });
    await waitFor(() => deps.elicitations.length === 1, 'elicitation 请求');
    deps.pendingElicitations.get(deps.elicitations[0]?.id as number)?.({
      action: 'accept',
      content: { answer: '  真名  ' },
    });
    assert.deepEqual(await answered, [{ id: 'q1', selected: [], custom: '真名' }]);
    const blank = responder.ask([{ id: 'q2', question: '空答' }]);
    await waitFor(() => deps.elicitations.length === 2, '第二次 elicitation');
    deps.pendingElicitations.get(deps.elicitations[1]?.id as number)?.({ action: 'accept', content: { answer: '  ' } });
    assert.deepEqual(await blank, [{ id: 'q2', selected: [] }]);
    const notString = responder.ask([{ id: 'q3', question: '非字符串' }]);
    await waitFor(() => deps.elicitations.length === 3, '第三次 elicitation');
    deps.pendingElicitations.get(deps.elicitations[2]?.id as number)?.({ action: 'accept', content: { answer: 7 } });
    assert.deepEqual(await notString, [{ id: 'q3', selected: [] }]);
    const declinedOpen = responder.ask([{ id: 'q4', question: '拒绝开放题' }]);
    await waitFor(() => deps.elicitations.length === 4, '第四次 elicitation');
    deps.pendingElicitations.get(deps.elicitations[3]?.id as number)?.({ action: 'decline' });
    assert.deepEqual(await declinedOpen, [{ id: 'q4', selected: [] }]);
  });

  test('能力未声明：多选/开放题显式失败；部分回答带进错误文本', async () => {
    const deps = new Deps();
    deps.supportsElicitationForm = false;
    const responder = new AcpQuestionUplink(deps).responder();
    await assert.rejects(
      () => responder.ask([{ id: 'q1', question: '多选', multiSelect: true, options: [{ label: 'X' }] }]),
      /未声明 elicitation 能力/u,
    );
    await assert.rejects(() => responder.ask([{ id: 'q1', question: '开放' }]), /未声明 elicitation 能力/u);
    const partial = responder.ask([
      { id: 'q1', question: '单选', options: [{ label: 'A' }] },
      { id: 'q2', question: '多选', multiSelect: true, options: [{ label: 'X' }] },
    ]);
    await waitFor(() => deps.permissions.length === 1, '第一题权限请求');
    deps.pending.get(deps.permissions[0]?.id as number)?.({ outcome: 'selected', optionId: 'A' });
    await assert.rejects(() => partial, /已收到前 1 题回答/u);
    class BrokenDeps extends Deps {
      public override allocateId(): number {
        throw '分配器炸了';
      }
    }
    await assert.rejects(
      () => new AcpQuestionUplink(new BrokenDeps()).responder().ask([{ id: 'q1', question: '单选', options: [{ label: 'A' }] }]),
      /分配器炸了/u,
    );
  });
});

describe('AcpStdioTransport', () => {
  test('入站：订阅前的消息先缓冲，订阅后回放；坏帧/空行丢弃', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new AcpStdioTransport(input, output, testHost.log);
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    input.write('not-json\n');
    input.write('   \n');
    await tick();
    const received: RpcMessage[] = [];
    transport.onMessage((message) => received.push(message));
    await waitFor(() => received.length === 1, '回放缓冲消息');
    assert.deepEqual(received[0], { jsonrpc: '2.0', id: 1, method: 'ping' });
    input.write('{"jsonrpc":"2.0","id":2,"method":"pong"}\n');
    await waitFor(() => received.length === 2, '实时消息');
    transport.onMessage((message) => received.push(message));
    assert.equal(received.length, 2);
  });

  test('出站：JSON + 换行写入；背压超限断连；关闭幂等', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
    const transport = new AcpStdioTransport(input, output, testHost.log);
    transport.send({ jsonrpc: '2.0', method: 'notifications/x' });
    await tick();
    assert.equal(chunks.join(''), '{"jsonrpc":"2.0","method":"notifications/x"}\n');
    const closed: number[] = [];
    transport.onClose(() => closed.push(1));
    transport.close();
    transport.close();
    assert.deepEqual(closed, [1]);
    transport.send({ jsonrpc: '2.0', method: 'notifications/after-close' });
    assert.equal(chunks.length, 1);
  });

  test('背压：writableLength 超 8 MiB 时断连且不写帧', () => {
    const input = new PassThrough();
    const writes: string[] = [];
    const fakeOutput = {
      writableLength: 9 * 1024 * 1024,
      write: (text: string): void => {
        writes.push(text);
      },
      on: (): void => undefined,
    } as unknown as NodeJS.WritableStream;
    const transport = new AcpStdioTransport(input, fakeOutput, testHost.log);
    let closed = 0;
    transport.onClose(() => {
      closed += 1;
    });
    transport.send({ jsonrpc: '2.0', method: 'notifications/x' });
    assert.deepEqual(writes, []);
    assert.equal(closed, 1);
  });

  test('EPIPE 守卫：输出流错误触发关闭；已关闭后 onClose 走微任务', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new AcpStdioTransport(input, output, testHost.log);
    let closed = 0;
    transport.onClose(() => {
      closed += 1;
    });
    output.emit('error', new Error('EPIPE'));
    assert.equal(closed, 1);
    let late = 0;
    transport.onClose(() => {
      late += 1;
    });
    await tick();
    assert.equal(late, 1);
    let closedAgain = 0;
    transport.onClose(() => {
      closedAgain += 1;
    });
    await tick();
    assert.equal(closedAgain, 1);
  });

  test('输入 EOF：readline close 触发关闭回调', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new AcpStdioTransport(input, output, testHost.log);
    let closed = 0;
    transport.onClose(() => {
      closed += 1;
    });
    input.end();
    await waitFor(() => closed === 1, 'EOF 关闭');
  });
});

describe('AgentAcpSession', () => {
  class FakeAgent implements AgentPort {
    public readonly calls: string[] = [];
    public readonly cancelled: { readonly reason: AgentCancelReason | undefined; readonly sessionId: string | undefined }[] = [];
    public result: AgentResult = { sessionId: 'sess-1', steps: 2, events: [], persisted: true };

    public async runTask(prompt: string, _images?: unknown, _files?: unknown, sessionId?: string): Promise<AgentResult> {
      this.calls.push(`runTask:${prompt}:${String(sessionId)}`);
      return this.result;
    }

    public async resume(sessionId: string, prompt: string): Promise<AgentResult> {
      this.calls.push(`resume:${sessionId}:${prompt}`);
      return this.result;
    }

    public async fork(): Promise<AgentResult> {
      throw new Error('unused');
    }

    public async replay(): Promise<readonly SessionEvent[]> {
      throw new Error('unused');
    }

    public async eventsOf(): Promise<readonly SessionEvent[]> {
      return [event('user', { content: 'history' })];
    }

    public cancelCurrentRun(reason?: AgentCancelReason, sessionId?: string): void {
      this.cancelled.push({ reason, sessionId });
    }

    public async resumeSuspended(_sessionId: string, _commands: readonly never[]): Promise<AgentResult> {
      return this.result;
    }
  }

  test('ACP 对挂起和保存失败返回可识别的错误', async () => {
    const agent = new FakeAgent();
    const session = new AgentAcpSession(agent, 'sess-1');
    agent.result = { ...agent.result, interrupted: true, persisted: true };
    await assert.rejects(session.run('暂停'), { code: 'TURN_SUSPENDED' });
    await assert.rejects(session.run('不能替代审批'), { code: 'TURN_SUSPENDED' });
    const unsaved = new AgentAcpSession(agent, 'sess-2');
    agent.result = { ...agent.result, persisted: false };
    await assert.rejects(unsaved.run('写入失败'), { code: 'TURN_NOT_SAVED' });
    agent.result = { sessionId: 'sess-1', steps: 1, events: [], verificationState: 'unverified' };
    await assert.rejects(unsaved.run('不得静默跳过'), { code: 'TURN_NOT_SAVED' });
    assert.equal(agent.calls.length, 2);
    assert.equal((await new AgentAcpSession(agent, 'sess-3').run('尚未核验')).verificationState, 'unverified');
  });

  test('首轮 runTask、后续 resume；load 之后也走 resume；cancel 按 sessionId 隔离', async () => {
    const agent = new FakeAgent();
    const session = new AgentAcpSession(agent, 'sess-1');
    const first = await session.run('第一轮');
    assert.deepEqual(agent.calls, ['runTask:第一轮:sess-1']);
    assert.deepEqual(first, { steps: 2, aborted: false, truncated: false });
    const second = await session.run('第二轮');
    assert.deepEqual(agent.calls[1], 'resume:sess-1:第二轮');
    assert.deepEqual(second, first);
    agent.result = { sessionId: 'sess-1', steps: 3, events: [], finalText: '答', aborted: true, truncated: true };
    const third = await session.run('第三轮');
    assert.deepEqual(third, { finalText: '答', steps: 3, aborted: true, truncated: true });
    const loaded = await session.load();
    assert.equal(loaded.length, 1);
    await session.run('第四轮');
    assert.equal(agent.calls.at(-1), 'resume:sess-1:第四轮');
    session.cancel();
    assert.deepEqual(agent.cancelled, [{ reason: 'user', sessionId: 'sess-1' }]);
  });
});
