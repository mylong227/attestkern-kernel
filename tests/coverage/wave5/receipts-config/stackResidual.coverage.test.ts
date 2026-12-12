/**
 * 覆盖补测（同目录其余 unc>5 文件 · 第一批）：
 *  - `src/kernel/bootstrap/receiptPersistence/receiptAppender.ts`
 *  - `src/kernel/config/capabilityMetadataToolPort.ts`
 *  - `src/kernel/transport/wsConnection/wsServer.ts`
 *  - `src/kernel/config/skillStackAssembler.ts` / `memoryStackAssembler.ts` / `corePortsAssembler.ts`
 *
 * 全部用注入式假端口与本地临时目录，不触网、不起外部进程。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { IncomingMessage, Server } from 'node:http';
import { afterAll, test } from 'vitest';

import { ReceiptAppender } from '../../../../src/kernel/bootstrap/receiptPersistence/receiptAppender.ts';
import { CapabilityMetadataToolPort } from '../../../../src/kernel/config/capabilityMetadataToolPort.ts';
import { CapabilityMetadataTool } from '../../../../src/kernel/adapters/tool/capability/capabilityMetadataTool.ts';
import { WsServer } from '../../../../src/kernel/transport/wsConnection/wsServer.ts';
import { WsFrameCodec } from '../../../../src/kernel/transport/wsFrameCodec.ts';
import { SkillStackAssembler } from '../../../../src/kernel/config/skillStackAssembler.ts';
import { MemoryStackAssembler } from '../../../../src/kernel/config/memoryStackAssembler.ts';
import { CorePortsAssembler } from '../../../../src/kernel/config/corePortsAssembler.ts';
import { ConfigError } from '../../../../src/kernel/config/configError.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { CapabilityStack } from '../../../../src/contracts/ports/config/capabilityStack.ts';
import type { LongTermMemoryPort } from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { AttestConfig } from '../../../../src/contracts/ports/config/attestConfig.ts';
import type { SandboxPort } from '../../../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-s-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 一条最小回执（追加器只负责序列化落盘）。 */
const receiptOf = (id: string): ActionReceipt =>
  ({ payload: { receiptId: id }, signature: null, anchors: [] }) as unknown as ActionReceipt;

test('ReceiptAppender：串行落盘、目录按需创建、flush 等队列', async () => {
  const dir = workspace();
  const path = join(dir, 'nested', 'receipts.jsonl');
  const appender = new ReceiptAppender(path);
  await Promise.all([appender.append(receiptOf('a')), appender.append(receiptOf('b'))]);
  await appender.flush();
  const lines = readFileSync(path, 'utf8').split(/\r?\n/u).filter((line) => line !== '');
  assert.deepEqual(
    lines.map((line) => (JSON.parse(line) as { payload: { receiptId: string } }).payload.receiptId),
    ['a', 'b'],
  );
});

test('ReceiptAppender：单次写失败只 reject 该次，但 flush 如实上报首个失败', async () => {
  const dir = workspace();
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'not-a-directory', 'utf8');
  const appender = new ReceiptAppender(join(blocker, 'receipts.jsonl'));
  await assert.rejects(appender.append(receiptOf('a')));
  await assert.rejects(appender.append(receiptOf('b')), '队列前移后第二次仍尝试写');
  // R4/p08-5：写盘失败后 flush 必须 reject（旧实现吞掉第一个失败、flush 恒 resolve = 假成功）。
  await assert.rejects(appender.flush(), /not-a-directory|ENOTDIR|EEXIST|EISDIR|ENOENT/u);
});

/** 造一个带固定元数据的资产协议切片替身。 */
const stackStub = (kinds: readonly string[]): CapabilityStack => {
  const schemas = new Map(
    kinds.map((kind) => [
      kind,
      {
        version: '1',
        defaultTrustTier: 'reviewed',
        defaultIsolation: 'workspace',
      },
    ]),
  );
  return {
    schemas: {
      kinds: () => [...schemas.keys()],
      has: (kind: string) => schemas.has(kind),
      schemaOf: (kind: string) =>
        schemas.get(kind) ?? {
          version: '0',
          defaultTrustTier: 'quarantined',
          defaultIsolation: 'none',
        },
    },
    registry: {
      recordsOfKind: (kind: string) =>
        kind === 'skill'
          ? [
              {
                asset: { name: 'alpha' },
                governance: { trustTier: 'reviewed', isolation: 'workspace', state: 'active' },
                lineage: { operator: 'twist:a+b' },
              },
              {
                asset: { notAName: true },
                governance: { trustTier: 'reviewed', isolation: 'workspace', state: 'active' },
                lineage: { operator: 'incumbent' },
              },
            ]
          : [],
    },
  } as unknown as CapabilityStack;
};

/** 工具定义。 */
const definitionOf = (name: string): ToolDefinition => ({
  name,
  description: `desc-${name}`,
  parameters: { type: 'object', properties: {} },
});

/** 宿主工具端口替身。 */
const innerPortOf = (
  definitions: readonly ToolDefinition[],
  options: { readonly listDirect?: boolean; readonly unregister?: boolean } = {},
): ToolPort & { readonly calls: string[] } => {
  const calls: string[] = [];
  const port: ToolPort & { readonly calls: string[] } = {
    name: 'host-tools',
    calls,
    list: () => definitions,
    execute: async (call: ToolCall, _context: ToolContext): Promise<ToolResult> => {
      calls.push(call.name);
      return { callId: call.id, ok: true, output: 'host' };
    },
  };
  if (options.listDirect === true) {
    Object.assign(port, { listDirect: () => [definitions[0] ?? definitionOf('fallback')] });
  }
  if (options.unregister === true) {
    Object.assign(port, { unregister: (name: string) => name === 'echo' });
  }
  return port;
};

test('CapabilityMetadataToolPort：清单追加、同名不覆盖、执行分流与反注册委托', async () => {
  const metadata = new CapabilityMetadataTool(() => stackStub(['skill']));
  const inner = innerPortOf([definitionOf('echo')]);
  const port = new CapabilityMetadataToolPort(inner, metadata);
  assert.equal(port.name, 'host-tools');
  assert.deepEqual(port.list().map((definition) => definition.name), ['echo', TOOL_NAMES.capabilityMetadata]);
  assert.deepEqual(port.listDirect().map((definition) => definition.name), ['echo', TOOL_NAMES.capabilityMetadata]);

  const metaResult = await port.execute(
    { id: 'c1', name: TOOL_NAMES.capabilityMetadata, arguments: {} },
    {} as ToolContext,
  );
  assert.equal(metaResult.ok, true);
  assert.match(metaResult.output ?? '', /"kind":"skill"/u);
  assert.deepEqual(inner.calls, [], '元数据工具不落到宿主端口');

  const hostResult = await port.execute({ id: 'c2', name: 'echo', arguments: {} }, {} as ToolContext);
  assert.equal(hostResult.output, 'host');
  assert.deepEqual(inner.calls, ['echo']);
  assert.equal(port.unregister('echo'), false, '宿主未实现 unregister 时如实 false');

  const withDirect = new CapabilityMetadataToolPort(
    innerPortOf([definitionOf('echo')], { listDirect: true }),
    metadata,
  );
  assert.equal(withDirect.listDirect().length, 2);

  const duplicate = new CapabilityMetadataToolPort(
    innerPortOf([definitionOf(TOOL_NAMES.capabilityMetadata)]),
    metadata,
  );
  assert.deepEqual(
    duplicate.list().map((definition) => definition.name),
    [TOOL_NAMES.capabilityMetadata],
    '宿主已注册同名工具时以宿主为准',
  );

  const withUnregister = new CapabilityMetadataToolPort(
    innerPortOf([definitionOf('echo')], { unregister: true }),
    metadata,
  );
  assert.equal(withUnregister.unregister('echo'), true);
  assert.equal(withUnregister.unregister('other'), false);
});

/** 假 socket：记录写出、可销毁、可发事件。 */
class FakeSocket extends EventEmitter {
  /** 写出的字节。 */
  public readonly written: Buffer[] = [];
  /** destroy 次数。 */
  public destroyed = 0;
  public write(chunk: Buffer | string): boolean {
    this.written.push(Buffer.from(chunk));
    return true;
  }
  public end(): void {
    // close 帧由 WsConnection 的 end 写出；本假 socket 只记录 write。
  }
  public destroy(): void {
    this.destroyed += 1;
  }
  /** 写出文本。 */
  public text(): string {
    return Buffer.concat(this.written).toString('utf8');
  }
}

/** 假 HTTP 服务器：只实现 `on('upgrade')`。 */
class FakeHttpServer extends EventEmitter {
  /** 触发 upgrade 事件。 */
  public upgrade(request: unknown, socket: Duplex, head: Buffer): void {
    this.emit('upgrade', request, socket, head);
  }
}

/** 造一个升级请求。 */
const upgradeRequest = (
  url: string,
  headers: Record<string, string | string[]>,
): IncomingMessage => ({ url, headers }) as unknown as IncomingMessage;

/** 服务端视角的掩码文本帧。 */
const maskedTextFrame = (text: string): Buffer => WsFrameCodec.buildDataFrame(
  Buffer.from(text, 'utf8'),
  0x1,
  'client',
);

test('WsServer：路径/头非法直接销毁，握手成功回 101 并交付首帧', () => {
  const http = new FakeHttpServer();
  const connections: string[] = [];
  const server = new WsServer(
    http as unknown as Server,
    (connection) => {
      connection.onMessage = (text) => {
        connections.push(text);
      };
    },
  );

  const wrongPath = new FakeSocket();
  http.upgrade(
    upgradeRequest('/other', { 'sec-websocket-key': 'k' }),
    wrongPath as unknown as Duplex,
    Buffer.alloc(0),
  );
  assert.equal(wrongPath.destroyed, 1);

  const missingKey = new FakeSocket();
  http.upgrade(upgradeRequest('/ws', {}), missingKey as unknown as Duplex, Buffer.alloc(0));
  assert.equal(missingKey.destroyed, 1);

  const duplicatedKey = new FakeSocket();
  http.upgrade(
    upgradeRequest('/ws', { 'sec-websocket-key': ['a', 'b'] }),
    duplicatedKey as unknown as Duplex,
    Buffer.alloc(0),
  );
  assert.equal(duplicatedKey.destroyed, 1);

  const success = new FakeSocket();
  http.upgrade(
    upgradeRequest('/ws?token=t', {
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      upgrade: 'WebSocket',
      'sec-websocket-version': '13',
      authorization: 'Bearer abc',
    }),
    success as unknown as Duplex,
    maskedTextFrame('hello'),
  );
  assert.match(success.text(), /^HTTP\/1\.1 101 Switching Protocols/u);
  assert.match(success.text(), /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/u);
  assert.deepEqual(connections, ['hello'], '首包必须在 onMessage 注册后 flush');

  server.closeAll();
  assert.equal(success.destroyed, 1);
  server.closeAll();
  assert.equal(success.destroyed, 1, 'closeAll 幂等');
});

test('WsServer：Upgrade/版本/鉴权失败分别回 400 / 426 / 401', () => {
  const http = new FakeHttpServer();
  const server = new WsServer(
    http as unknown as Server,
    () => undefined,
    (request) => request.headers['authorization'] === 'Bearer ok',
  );

  const noUpgrade = new FakeSocket();
  http.upgrade(
    upgradeRequest('/ws', { 'sec-websocket-key': 'k', 'sec-websocket-version': '13' }),
    noUpgrade as unknown as Duplex,
    Buffer.alloc(0),
  );
  assert.match(noUpgrade.text(), /400 Bad Request/u);
  assert.equal(noUpgrade.destroyed, 1);

  const noVersion = new FakeSocket();
  http.upgrade(
    upgradeRequest('/ws', { 'sec-websocket-key': 'k', upgrade: 'websocket' }),
    noVersion as unknown as Duplex,
    Buffer.alloc(0),
  );
  assert.match(noVersion.text(), /400 Bad Request/u);

  const oldVersion = new FakeSocket();
  http.upgrade(
    upgradeRequest('/ws', {
      'sec-websocket-key': 'k',
      upgrade: 'websocket',
      'sec-websocket-version': '8',
    }),
    oldVersion as unknown as Duplex,
    Buffer.alloc(0),
  );
  assert.match(oldVersion.text(), /426 Upgrade Required/u);
  assert.match(oldVersion.text(), /Sec-WebSocket-Version: 13/u);

  const unauthorized = new FakeSocket();
  http.upgrade(
    upgradeRequest('/ws', {
      'sec-websocket-key': 'k',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
    }),
    unauthorized as unknown as Duplex,
    Buffer.alloc(0),
  );
  assert.match(unauthorized.text(), /401 Unauthorized/u);

  const authorized = new FakeSocket();
  http.upgrade(
    upgradeRequest('/ws', {
      'sec-websocket-key': 'k',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      authorization: 'Bearer ok',
    }),
    authorized as unknown as Duplex,
    Buffer.alloc(0),
  );
  assert.match(authorized.text(), /101 Switching Protocols/u);
  server.closeAll();
});

test('SkillStackAssembler：配置技能池 + 工作区发现（显式同名优先、可整体关闭）', () => {
  const root = workspace();
  const skillDir = join(root, '.attestkern', 'skills', 'alpha');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    '---\nname: alpha\ndescription: 工作区版本\ntags: [ws]\n---\n正文',
    'utf8',
  );
  const explicit = {
    name: 'alpha',
    description: '显式版本',
    instructions: '显式正文',
  };
  const config = {
    workspaceRoot: root,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    skills: [explicit, { name: 'beta', description: 'b', instructions: 'i' }],
    // 2026-12-12 CR4：工作区技能改为显式开启（缺省关）。
    allowWorkspaceSkills: true,
  } as unknown as AttestConfig;

  const stack = SkillStackAssembler.assembleSkillStack(config);
  assert.deepEqual(stack.skillRegistry.list().map((skill) => skill.name).sort(), ['alpha', 'beta']);
  assert.equal(stack.skillRegistry.get('alpha')?.description, '显式版本', '显式同名优先');

  const withoutWorkspace = SkillStackAssembler.assembleSkillStack({
    ...config,
    allowWorkspaceSkills: false,
  } as AttestConfig);
  assert.deepEqual(withoutWorkspace.skillRegistry.list().map((skill) => skill.name).sort(), ['alpha', 'beta']);

  // 缺省（不传）必须**不**发现工作区技能——否则「clone 仓库即注入系统提示」。
  const defaultOff = SkillStackAssembler.assembleSkillStack({
    ...config,
    allowWorkspaceSkills: undefined,
    skills: undefined,
  } as unknown as AttestConfig);
  assert.deepEqual(defaultOff.skillRegistry.list().map((skill) => skill.name), []);

  const discovered = SkillStackAssembler.assembleSkillStack({
    ...config,
    skills: undefined,
  } as unknown as AttestConfig);
  assert.deepEqual(discovered.skillRegistry.list().map((skill) => skill.name), ['alpha']);
});

test('MemoryStackAssembler：缺省文件记忆、注入优先、加密路径与蒸馏分支', () => {
  const root = workspace();
  const base = {
    workspaceRoot: root,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
  } as unknown as AttestConfig;

  const defaults = MemoryStackAssembler.assembleMemoryStack(base, undefined);
  assert.equal(defaults.memoryExtractor, undefined);
  assert.ok(defaults.longTermMemory !== undefined);
  assert.ok(defaults.scratchpad !== undefined);
  assert.ok(defaults.repoMapContext !== undefined);

  const injected = { name: 'injected-memory' } as unknown as LongTermMemoryPort;
  const withInjected = MemoryStackAssembler.assembleMemoryStack(
    { ...base, longTermMemory: injected },
    undefined,
  );
  assert.equal(withInjected.longTermMemory, injected);

  const encrypted = MemoryStackAssembler.assembleMemoryStack(
    {
      ...base,
      longTermMemoryPath: join(root, 'ltm', 'memory.jsonl'),
      longTermMemoryKeyFile: join(root, 'ltm', 'memory.key'),
    } as unknown as AttestConfig,
    new MockModel(),
  );
  assert.ok(encrypted.longTermMemory !== undefined);

  const consolidated = MemoryStackAssembler.assembleMemoryStack(
    { ...base, memoryConsolidate: true, memoryIncludeToolOutput: true } as unknown as AttestConfig,
    new MockModel(),
  );
  assert.ok(consolidated.memoryExtractor !== undefined);
  const noModel = MemoryStackAssembler.assembleMemoryStack(
    { ...base, memoryConsolidate: true } as unknown as AttestConfig,
    undefined,
  );
  assert.equal(noModel.memoryExtractor, undefined, '无模型时不装配蒸馏器');
});

/** 显式沙箱（避免装配器走 OS 探测）。 */
const sandboxStub = (): SandboxPort =>
  ({ name: 'policy', check: async () => ({ allowed: true }) }) as unknown as SandboxPort;

/** 最小 CorePorts 装配配置。 */
const coreConfigOf = (root: string, overrides: Record<string, unknown> = {}): AttestConfig =>
  ({
    workspaceRoot: root,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    sandbox: sandboxStub(),
    ...overrides,
  }) as unknown as AttestConfig;

test('CorePortsAssembler：缺省端口切片与变更追踪钩子', () => {
  const root = workspace();
  const assembly = CorePortsAssembler.assembleCorePorts(coreConfigOf(root));
  assert.equal(assembly.ports.sandbox.name, 'policy');
  assert.equal(assembly.ports.turnDiff, true);
  assert.ok(assembly.ports.turnDiffTracker !== undefined);
  assert.ok(assembly.ports.hooks !== undefined);
  assert.equal(assembly.calibratedApproval, undefined, '未开启校准自主性时不包装饰器');
  assert.ok(assembly.ports.events !== undefined);
  assert.ok(assembly.ports.todo !== undefined);
  assert.ok(assembly.ports.plan !== undefined);
  assert.ok(assembly.ports.discovery !== undefined);
  assert.ok(assembly.ports.retrieval !== undefined);
  assert.ok(assembly.ports.escalation !== undefined);
  assert.ok(assembly.ports.elevatedSandbox !== undefined);
});

test('CorePortsAssembler：turnDiff 关闭 / 校准自主性开启 / 外溢预览超限', () => {
  const root = workspace();
  const noDiff = CorePortsAssembler.assembleCorePorts(
    coreConfigOf(root, { turnDiff: false }),
  );
  assert.equal(noDiff.ports.turnDiff, false);
  assert.equal(noDiff.ports.turnDiffTracker, undefined);
  assert.equal(noDiff.ports.hooks, undefined);

  const calibrated = CorePortsAssembler.assembleCorePorts(
    coreConfigOf(root, { calibratedAutonomy: { enabled: true } }),
  );
  assert.ok(calibrated.calibratedApproval !== undefined);

  assert.throws(
    () => CorePortsAssembler.assembleCorePorts(coreConfigOf(root, { spillPreviewBytes: 24_001 })),
    (error: unknown) => error instanceof ConfigError && /spillPreviewBytes/u.test(error.message),
  );
});
