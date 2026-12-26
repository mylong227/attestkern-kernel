/**
 * wave6 / cov-v：DPAPI 配置加解密、事件端口扇出、动作回执记录器、凭据解析、默认提示片段。
 *
 * DPAPI 全部用 `vi.spyOn` 打桩（零 PowerShell / 零真实密钥）；无临时目录。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import { ErrorCode } from '../../../../src/contracts/errors/attestError.ts';
import { RequiredObserverError } from '../../../../src/contracts/errors/requiredObserverError.ts';
import { ActionReceiptRecorder } from '../../../../src/kernel/bootstrap/attestKernelEventPorts/actionReceiptRecorder.ts';
import { ReceiptObservingEventPort } from '../../../../src/kernel/bootstrap/attestKernelEventPorts/receiptObservingEventPort.ts';
import { TeeEventPort } from '../../../../src/kernel/bootstrap/attestKernelEventPorts/teeEventPort.ts';
import { CredentialResolver } from '../../../../src/kernel/config/credentialResolver.ts';
import { DefaultPromptFragments } from '../../../../src/kernel/config/defaultPromptFragments.ts';
import { DpapiConfig } from '../../../../src/kernel/config/dpapiConfig.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { Dpapi } from '../../../../src/kernel/config/dpapi.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { ReceiptAppendRequest } from '../../../../src/contracts/ports/receipts/receiptChainPort.ts';
import type { ReceiptChain } from '../../../../src/kernel/receipts/receiptChain.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { FileConfig } from '../../../../src/contracts/ports/config/fileConfig.ts';
import type { VaultPort } from '../../../../src/contracts/ports/memory/vault/vaultPort.ts';

const dpapi = new Dpapi();
const dpapiConfig = new DpapiConfig(() => dpapi);

afterEach(() => {
  vi.restoreAllMocks();
});

const receiptOf = (toolName: string): ActionReceipt =>
  ({
    payload: { kind: 'tool_call', toolName, argsDigest: 'digest' },
    signature: null,
    anchors: [],
  }) as unknown as ActionReceipt;

const eventOf = (
  type: SessionEvent['type'],
  sessionId: string,
  payload: Record<string, unknown>,
): SessionEvent => ({
  id: `${sessionId}-${type}-${String(payload['callId'] ?? '')}`,
  sessionId,
  timestamp: '2026-12-06T00:00:00.000Z',
  type,
  seq: 1,
  payload,
});

test('DpapiConfig：非 Windows 原样返回（绝不假装加密）', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(false);
  const config = { apiKey: 'plain', providerKeys: { openai: 'k' } } as FileConfig;
  assert.equal(dpapiConfig.open(config), config);
  assert.equal(dpapiConfig.seal(config), config);
});

test('DpapiConfig.open：解出 apiKey / providerKeys 并删除密文形态；已明文的不覆盖', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  vi.spyOn(dpapi, 'unprotect').mockImplementation((cipher: string) => `plain-${cipher}`);
  const opened = dpapiConfig.open({
    apiKeyDpapi: 'c1',
    providerKeysDpapi: { openai: 'c2' },
  } as FileConfig);
  assert.equal(opened.apiKey, 'plain-c1');
  assert.deepEqual(opened.providerKeys, { openai: 'plain-c2' });
  assert.equal('apiKeyDpapi' in opened, false);
  assert.equal('providerKeysDpapi' in opened, false);

  const alreadyPlain = dpapiConfig.open({
    apiKey: 'explicit',
    providerKeys: { anthropic: 'keep' },
    apiKeyDpapi: 'c1',
    providerKeysDpapi: { openai: 'c2' },
  } as FileConfig);
  assert.equal(alreadyPlain.apiKey, 'explicit');
  assert.deepEqual(alreadyPlain.providerKeys, { anthropic: 'keep' });
});

test('DpapiConfig.seal：明文转密文；空 apiKey 不加密；空 providerKeys 不留字段', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  vi.spyOn(dpapi, 'protect').mockImplementation((plain: string) => `cipher-${plain}`);
  const sealed = dpapiConfig.seal({
    apiKey: 'sk-1',
    providerKeys: { openai: 'k1' },
  } as FileConfig);
  assert.equal(sealed.apiKeyDpapi, 'cipher-sk-1');
  assert.deepEqual(sealed.providerKeysDpapi, { openai: 'cipher-k1' });
  assert.equal('apiKey' in sealed, false);
  assert.equal('providerKeys' in sealed, false);

  const empty = dpapiConfig.seal({ apiKey: '', providerKeys: {} } as FileConfig);
  assert.equal('apiKeyDpapi' in empty, false);
  assert.equal('providerKeysDpapi' in empty, false);
  assert.equal(empty.apiKey, '');
});

test('DpapiConfig.open：解密失败 ⇒ 带字段名的可行动错误', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  vi.spyOn(dpapi, 'unprotect').mockImplementation(() => {
    throw new Error('bad cipher');
  });
  assert.throws(
    () => dpapiConfig.open({ providerKeysDpapi: { openai: 'bad' } } as FileConfig),
    /providerKeysDpapi\["openai"\] 解密失败.*bad cipher/u,
  );
});

/** 记录型事件端口。 */
class RecordingPort implements EventPort {
  public readonly name: string;
  public readonly events: SessionEvent[] = [];
  public flushes = 0;
  public readonly throwOnEmit: boolean;
  public readonly throwOnFlush: boolean;

  public constructor(name: string, throwOnEmit = false, throwOnFlush = false) {
    this.name = name;
    this.throwOnEmit = throwOnEmit;
    this.throwOnFlush = throwOnFlush;
  }

  public emit(event: SessionEvent): void {
    if (this.throwOnEmit) throw new Error('emit-boom');
    this.events.push(event);
  }

  public async flush(): Promise<void> {
    this.flushes += 1;
    if (this.throwOnFlush) throw new Error('flush-boom');
  }
}

test('TeeEventPort：单端口异常只告警，其余端口照常收到事件/被 flush', async () => {
  const broken = new RecordingPort('broken', true, true);
  const healthy = new RecordingPort('healthy');
  const noFlush: EventPort = { name: 'no-flush', emit: () => undefined };
  const tee = new TeeEventPort([broken, healthy, noFlush]);
  tee.emit(eventOf('system', 's1', {}));
  assert.equal(healthy.events.length, 1);
  await tee.flush();
  assert.equal(healthy.flushes, 1);
});

/** 可注入 observe/flush 行为的假记录器（结构收窄到端口用到的两个方法）。 */
class ThrowingRecorder {
  public flushes = 0;
  public readonly throwOnObserve: boolean;
  public readonly throwOnFlush: boolean;

  public constructor(throwOnObserve = false, throwOnFlush = false) {
    this.throwOnObserve = throwOnObserve;
    this.throwOnFlush = throwOnFlush;
  }

  public observe(_event: SessionEvent): void {
    if (this.throwOnObserve) throw new Error('observe-boom');
  }

  public async flush(): Promise<void> {
    this.flushes += 1;
    if (this.throwOnFlush) throw new Error('recorder-flush-boom');
  }
}

const requiredFailure = (stage: 'observe' | 'flush', message: string) => (error: unknown): boolean => {
  assert.ok(error instanceof RequiredObserverError);
  assert.equal(error.code, ErrorCode.VERIFICATION_FAILED);
  assert.ok(error.message.includes(stage));
  assert.ok(error.cause instanceof Error);
  assert.equal(error.cause.message, message);
  return true;
};

test('ReceiptObservingEventPort：普通事件继续转发，必需观察失败和回执刷新失败阻断下游', async () => {
  const inner = new RecordingPort('inner');
  const recorder = new ThrowingRecorder(true);
  const port = new ReceiptObservingEventPort(
    inner,
    recorder as unknown as ActionReceiptRecorder,
  );
  assert.equal(port.name, 'receipts:inner');
  port.emit(eventOf('system', 's1', {}));
  assert.equal(inner.events.length, 1);
  for (const type of ['tool_call', 'tool_result'] as const) {
    assert.throws(
      () => port.emit(eventOf(type, 's1', {})),
      requiredFailure('observe', 'observe-boom'),
    );
  }
  assert.equal(inner.events.length, 1);

  const downstream = new RecordingPort('inner2');
  const failing = new ReceiptObservingEventPort(
    downstream,
    new ThrowingRecorder(false, true) as unknown as ActionReceiptRecorder,
  );
  await assert.rejects(failing.flush(), requiredFailure('flush', 'recorder-flush-boom'));
  assert.equal(downstream.flushes, 0);
  const ok = new ReceiptObservingEventPort(inner, recorder as unknown as ActionReceiptRecorder);
  await ok.flush();
  assert.equal(recorder.flushes, 1);
  assert.equal(inner.flushes, 1);
});

/** 假回执链：记录追加请求，可注入失败。 */
class FakeChain {
  public readonly appended: ReceiptAppendRequest[] = [];
  public failNext = false;

  public async append(request: ReceiptAppendRequest): Promise<ActionReceipt> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('chain-boom');
    }
    this.appended.push(request);
    return receiptOf(request.action.kind === 'tool_call' ? request.action.toolName : 'other');
  }

  public length(): number {
    return this.appended.length;
  }

  public export(): readonly ActionReceipt[] {
    return [];
  }
}

test('ActionReceiptRecorder：未开启 / 缺 callId / 未配对的事件全部忽略', async () => {
  const chain = new FakeChain();
  const disabled = new ActionReceiptRecorder(chain as unknown as ReceiptChain, false);
  disabled.observe(eventOf('tool_call', 's', { callId: 'c1', name: 'read' }));
  await disabled.flush();
  assert.equal(chain.appended.length, 0);

  const recorder = new ActionReceiptRecorder(chain as unknown as ReceiptChain, true);
  recorder.observe(eventOf('tool_call', 's', { name: 'read' }));
  recorder.observe(eventOf('tool_call', 's', { callId: 'c1' }));
  recorder.observe(eventOf('system', 's', {}));
  recorder.observe(eventOf('tool_result', 's', {}));
  recorder.observe(eventOf('tool_result', 's', { callId: 'unknown' }));
  await recorder.flush();
  assert.equal(chain.appended.length, 0);
});

test('ActionReceiptRecorder：配对成功记 ok；persist 被调用；chain 失败让 flush reject', async () => {
  const chain = new FakeChain();
  const persisted: ActionReceipt[] = [];
  const recorder = new ActionReceiptRecorder(
    chain as unknown as ReceiptChain,
    true,
    async (receipt) => {
      persisted.push(receipt);
    },
  );
  recorder.observe(eventOf('tool_call', 's1', { callId: 'c1', name: 'read_file', args: { a: 1 } }));
  recorder.observe(eventOf('tool_result', 's1', { callId: 'c1', ok: true }));
  await recorder.flush();
  assert.equal(chain.appended.length, 1);
  assert.equal(persisted.length, 1);
  const request = chain.appended[0];
  assert.equal(request?.action.kind, 'tool_call');

  const failing = new ActionReceiptRecorder(chain as unknown as ReceiptChain, true);
  failing.observe(eventOf('tool_call', 's2', { callId: 'c2', name: 'write' }));
  chain.failNext = true;
  failing.observe(eventOf('tool_result', 's2', { callId: 'c2', ok: false }));
  await assert.rejects(failing.flush(), /chain-boom/u);

  // 非 Error 抛出值也要归一为 Error（错误面不允许出现裸字符串）。
  const stringThrow = new ActionReceiptRecorder(chain as unknown as ReceiptChain, true);
  const original = chain.append.bind(chain);
  chain.append = async () => {
    throw 'string-boom';
  };
  stringThrow.observe(eventOf('tool_call', 's3', { callId: 'c3', name: 'read' }));
  stringThrow.observe(eventOf('tool_result', 's3', { callId: 'c3', ok: true }));
  await assert.rejects(stringThrow.flush(), /string-boom/u);
  chain.append = original;
});

test('ActionReceiptRecorder：待配对表超上限时有界淘汰并留下告警', async () => {
  const chain = new FakeChain();
  const recorder = new ActionReceiptRecorder(chain as unknown as ReceiptChain, true);
  for (let index = 0; index < 2_001; index += 1) {
    recorder.observe(eventOf('tool_call', 's', { callId: `c-${String(index)}`, name: 'read' }));
  }
  await recorder.flush();
  assert.equal(chain.appended.length, 0);
});

test('CredentialResolver：无 vault 时退化为纯环境；环境优先于 vault', async () => {
  const noVault = new CredentialResolver(undefined);
  assert.deepEqual(await noVault.hydrateEnv(['ATTESTKERN_COV_V_KEY']), []);
  assert.equal(noVault.hasVault, false);
  assert.equal(await noVault.resolve('ATTESTKERN_COV_V_KEY'), undefined);

  const secrets = new Map([['ATTESTKERN_COV_V_KEY', 'from-vault']]);
  const vault = {
    getSecret: async (name: string) => secrets.get(name),
  } as unknown as VaultPort;
  const resolver = new CredentialResolver(vault);
  assert.equal(resolver.hasVault, true);
  await KernelEnv.withSnapshot({}, async () => {
    assert.equal(await resolver.resolve('ATTESTKERN_COV_V_KEY'), 'from-vault');
    assert.deepEqual(await resolver.hydrateEnv(['ATTESTKERN_COV_V_KEY']), ['ATTESTKERN_COV_V_KEY']);
    assert.equal(KernelEnv.current()['ATTESTKERN_COV_V_KEY'], 'from-vault');
  });
  await KernelEnv.withSnapshot({ ATTESTKERN_COV_V_KEY: 'from-env' }, async () => {
    assert.equal(await resolver.resolve('ATTESTKERN_COV_V_KEY'), 'from-env');
    assert.deepEqual(await resolver.hydrateEnv(['ATTESTKERN_COV_V_KEY']), []);
  });
});

test('DefaultPromptFragments：编码 Agent 片段 / 环境片段（显式与缺省）', () => {
  const explicit = DefaultPromptFragments.codingAgent({ platform: 'linux', shell: 'bash' });
  assert.equal(explicit.length, 1);
  assert.ok((explicit[0] ?? '').length > 0);
  const fromCurrent = DefaultPromptFragments.codingAgent();
  assert.equal(fromCurrent.length, 1);
  const environment = DefaultPromptFragments.environmentFragment({
    platform: 'win32',
    shell: 'powershell',
  });
  assert.equal(environment.length, 1);
  assert.equal((environment[0] ?? '').startsWith('\n'), false);
  const current = DefaultPromptFragments.currentEnvironment();
  assert.equal(current.platform, process.platform);
});
