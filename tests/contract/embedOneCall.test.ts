/**
 * 契约测试：一次调用接入全部宿主侧能力（`@attestkern/kernel/embed`）。
 *
 * 这个文件锁的是「最少代码 = 全部能力」这个承诺，而不是某个实现细节：
 *  1. **一个 import + 一次 AttestKernel.create()** 就能拿到主循环、工作台、回执、MCP 客户端；
 *  2. 每一项能力都真的通电：跑一个工具回合并从工作台 HTTP 面读到投影；
 *     每次工具调用自动入回执链，审计包可离线复核（签名被真实验证）；
 *  3. 逃生口仍在：`runtime` 暴露全部端口，`config` 可透传任意内核配置；
 *  4. `close()` 幂等并真的释放资源（MCP 反注册、工作台关端口）。
 *
 * 只经公开入口（顶层 `src/index.ts`；句柄类型经 `src/embed.ts`）与公开端口类型导入。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signSync, verify as verifySync } from 'node:crypto';
import { mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AuditPacks,
  AutoApproval,
  MemoryStorage,
  JsonlStorage,
  MockModel,
  PassthroughSandbox,
  type AuditPack,
  type EventPort,
  type ModelPort,
  type SessionEvent,
} from '../../src/index.ts';
import {
  AuditBundles,
  DisclosurePacks,
  ExecutionCertificates,
  type SignedAuditBundle,
  type SignedDisclosurePack,
  type SignedExecutionCertificate,
} from '../../src/receipts.ts';
import type {
  McpConnectorPort,
  McpConnectionHandle,
} from '../../src/mcp.ts';
import type { McpClientPort } from '../../src/mcp.ts';
import type { McpServerConfig } from '../../src/mcp.ts';
import { AdapterCombinationGuard, AttestKernel } from '../../src/embed.ts';

/** 临时工作区（不污染仓库）。 */
const workspace = async (): Promise<string> => {
  return mkdtemp(join(tmpdir(), 'attestkern-embed-'));
}

/** 读一个 HTTP JSON 路由。 */
const getJson = async (url: string): Promise<Record<string, unknown>> => {
  const response = await fetch(url);
  assert.equal(response.status, 200, `GET ${url} 应为 200`);
  return (await response.json()) as Record<string, unknown>;
}

/** 假远端客户端：只提供网关需要的工具面。 */
const fakeClient = (): McpClientPort => {
  return {
    initialize: async () => ({
      protocolVersion: '2026-07-28',
      capabilities: { tools: {} },
      serverInfo: { name: 'fake-server', version: '0' },
    }),
    listTools: async () => [
      {
        name: 'echo',
        description: '回显',
        inputSchema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
        },
      },
    ],
    callTool: async (_name, args) => ({
      content: [{ type: 'text', text: String(args['message'] ?? '') }],
      isError: false,
    }),
    listResources: async () => [],
    readResource: async () => {
      throw new Error('not used');
    },
    listPrompts: async () => [],
    getPrompt: async () => '',
    ping: async () => true,
    close: () => undefined,
  };
}

/** 记录收到配置的假连接器。 */
const fakeConnector = (received: McpServerConfig[]): McpConnectorPort => {
  return {
    connect: async (server): Promise<McpConnectionHandle> => {
      received.push(server);
      return {
        client: fakeClient(),
        info: {
          protocolVersion: '2026-07-28',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-server', version: '0' },
        },
        close: () => undefined,
      };
    },
  };
}

test('m11-embed-one-call：一次调用装配主循环 + 工作台 + 回执，能力清单可核对', async () => {
  const kernel: AttestKernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: true,
    maxSteps: 4,
  });
  try {
    const before = kernel.capabilities();
    assert.equal(before.model, 'mock');
    assert.equal(before.storage, 'memory');
    assert.ok(before.tools >= 10, `内置工具面应已注册（实际 ${String(before.tools)}）`);
    assert.equal(before.approvals, 'auto');
    assert.equal(before.sandbox, 'passthrough');
    assert.equal(before.planMode, false);
    assert.ok(before.workbench !== undefined, '显式 workbench:true 应启动工作台');
    assert.ok(before.receipts !== undefined, '缺省应启用回执');
    assert.equal(before.receipts?.signed, true);

    const result = await kernel.runTask('执行一条命令并汇报');
    assert.ok(result.sessionId.length > 0);
    assert.ok((result.finalText ?? '').length > 0);

    // 工作台：同一条会话的投影与列表都可用（UI 只做呈现）。
    const base = `http://${before.workbench?.host ?? '127.0.0.1'}:${String(before.workbench?.port ?? 0)}`;
    const state = await getJson(`${base}/api/sessions/${result.sessionId}/state`);
    const messages = state['messages'] as readonly { kind: string; toolName?: string }[];
    assert.ok(messages.some((message) => message.kind === 'tool' && message.toolName === 'shell'));
    const sessions = await getJson(`${base}/api/sessions`);
    assert.ok(
      (sessions['sessions'] as readonly { sessionId: string }[]).some(
        (session) => session.sessionId === result.sessionId,
      ),
    );

    // 回执：每次工具调用自动入链，审计包可被第三方离线复核。
    await kernel.receipts?.flush();
    const after = kernel.capabilities();
    const receiptCount = after.receipts?.count ?? 0;
    assert.ok(receiptCount >= 1, '工具调用应至少产生一条回执');
    const pack = kernel.receipts?.pack();
    assert.ok(pack !== undefined);
    assert.equal(pack?.receipts.length, receiptCount);
    assert.ok(pack?.receipts.every((receipt) => receipt.payload.action.kind === 'tool_call'));
    const verdict = AuditPacks.verify(pack, kernel.receipts?.trustStore() ?? {});
    assert.equal(verdict.ok, true, `审计包应复核通过：${JSON.stringify(verdict.problems)}`);
    assert.equal(verdict.signatureChecked, true);
    assert.equal(verdict.receiptCount, receiptCount);

    // 工作台审计端点与包里的是同一份复核语义。
    const audit = await (
      await fetch(`${base}/api/audit/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pack, trustStore: kernel.receipts?.trustStore() }),
      })
    ).json();
    assert.equal((audit as { ok?: boolean }).ok, true);
  } finally {
    await kernel.close();
    await kernel.close(); // 幂等
  }
});

test('m11-embed-mcp-serve：mcpServe 发布服务端（GET 健康）且 close 关端口', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: false,
    mcpServe: true,
  });
  const url = kernel.mcpServe?.url;
  assert.ok(url !== undefined, 'mcpServe:true 应发布服务端');
  try {
    assert.equal(kernel.capabilities().mcpServe?.url, url);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const health = (await response.json()) as { status?: string; transport?: string };
    assert.equal(health.status, 'ok');
    assert.equal(health.transport, 'streamable-http');
  } finally {
    await kernel.close();
  }
  await assert.rejects(fetch(url), 'close 应关闭 MCP 服务端端口');
});

test('m11-embed-mcp：配置 mcpServers 即连接并注册远端工具，close 反注册', async () => {
  const received: McpServerConfig[] = [];
  const servers: McpServerConfig[] = [
    { name: 'demo', url: 'https://127.0.0.1:9/mcp', auth: { type: 'bearer', token: 'secret' } },
  ];
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: false,
    mcpServers: servers,
    mcp: { connector: fakeConnector(received) },
  });
  try {
    assert.deepEqual(received, servers, 'auth 配置必须原样到达连接器');
    assert.deepEqual(kernel.mcp?.tools, ['demo__echo']);
    assert.ok(kernel.runtime.tools.list().some((definition) => definition.name === 'demo__echo'));
    assert.deepEqual(kernel.capabilities().mcp?.tools, ['demo__echo']);
    assert.equal(kernel.capabilities().workbench, undefined);
    assert.equal(kernel.capabilities().receipts, undefined);
  } finally {
    await kernel.close();
  }
  assert.ok(
    !kernel.runtime.tools.list().some((definition) => definition.name === 'demo__echo'),
    'close 必须反注册远端工具',
  );
});

test('m11-embed-events-fanout：显式 events 与工作台 hub 都收到同一份事件', async () => {
  const seen: SessionEvent[] = [];
  const collector: EventPort = {
    name: 'test-collector',
    emit: (event) => {
      seen.push(event);
    },
  };
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: true,
    receipts: false,
    config: { events: collector, maxSteps: 4 },
  });
  try {
    const result = await kernel.runTask('执行一条命令');
    assert.ok(seen.some((event) => event.type === 'tool_call'), '显式 EventPort 应收到 tool_call');
    assert.ok(seen.some((event) => event.type === 'assistant'), '显式 EventPort 应收到 assistant');
    // 工作台 hub 同时收到同一份事件（state 能投影出工具结果）。
    const base = `http://${kernel.workbench?.host ?? '127.0.0.1'}:${String(kernel.workbench?.port ?? 0)}`;
    const state = await getJson(`${base}/api/sessions/${result.sessionId}/state`);
    const messages = state['messages'] as readonly { kind: string; toolName?: string }[];
    assert.ok(messages.some((message) => message.kind === 'tool' && message.toolName === 'shell'));
  } finally {
    await kernel.close();
  }
});

test('m11-embed-receipts-off：未签名回执如实 signature:null，signSummary 拒绝签发', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { sign: false, issuerId: 'unsigned-demo' },
  });
  try {
    await kernel.runTask('执行一条命令');
    await kernel.receipts?.flush();
    const handle = kernel.receipts;
    assert.ok(handle !== undefined);
    assert.equal(handle.signed, false);
    assert.equal(handle.anchored, false);
    assert.equal(handle.chain.length(), 1);
    assert.ok(handle.pack().receipts.every((receipt) => receipt.signature === null));
    assert.deepEqual(handle.trustStore(), {});
    await assert.rejects(handle.signSummary(), /signer/);
  } finally {
    await kernel.close();
  }

  // sign:false 与 signer 同时给是配置矛盾：fail-closed，不静默取舍。
  const fakeSigner = {
    kid: 'k',
    alg: 'EdDSA' as const,
    sign: async (bytes: Uint8Array) => bytes,
  };
  await assert.rejects(
    AttestKernel.create({
      workspaceRoot: await workspace(),
      model: new MockModel(),
      storage: new MemoryStorage(),
      workbench: false,
      receipts: { sign: false, signer: fakeSigner },
    }),
    /互斥/,
  );

  // 未签名证书不能冒充证明：sign:false + certificates 直接拒绝。
  await assert.rejects(
    AttestKernel.create({
      workspaceRoot: await workspace(),
      model: new MockModel(),
      storage: new MemoryStorage(),
      workbench: false,
      receipts: { sign: false, certificates: true },
    }),
    /互斥/,
  );
});

test('m11-embed-config-passthrough：config 透传真的生效（planMode / turnDiff / skills）', async () => {
  const textModel: ModelPort = {
    name: 'noop',
    generate: async () => ({ text: 'ok' }),
  };
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: textModel,
    storage: new MemoryStorage(),
    workbench: false,
    receipts: false,
    config: {
      planMode: true,
      turnDiff: false,
      skills: [{ name: 'demo-skill', description: '演示', instructions: '只做演示' }],
    },
  });
  try {
    assert.equal(kernel.capabilities().planMode, true);
    assert.equal(kernel.runtime.turnDiff, undefined);
    assert.ok(
      kernel.config.skillRegistry.list().some((skill) => skill.name === 'demo-skill'),
      '注入的技能应进入运行时注册表',
    );
  } finally {
    await kernel.close();
  }
});

test('m11-embed-mcp-serve-failclosed：非回环绑定无令牌直接拒绝', async () => {
  await assert.rejects(
    AttestKernel.create({
      workspaceRoot: await workspace(),
      model: new MockModel(),
      storage: new MemoryStorage(),
      workbench: false,
      receipts: false,
      mcpServe: { host: '0.0.0.0' },
    }),
  );
});

test('m11-embed-telemetry：telemetry:true 自动落盘哈希链，record/verify 可用', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    workbench: false,
    receipts: false,
    telemetry: true,
  });
  try {
    const handle = kernel.telemetry;
    assert.ok(handle !== undefined, 'telemetry:true 应构造遥测端口');
    const seq = handle.record({
      id: 't1',
      kind: 'selfcheck',
      operator: 'suite',
      configSnapshot: {},
      metrics: { latencyMs: 1 },
      verdict: 'pass',
      provenance: 'production',
    });
    assert.equal(seq, 1);
    const report = handle.verify();
    assert.equal(report.ok, true);
    assert.equal(report.count, 1);
    assert.equal(kernel.capabilities().telemetry, true);
  } finally {
    await kernel.close();
  }

  // 显式 false 必须压过 config.runtimeTelemetry（「关」不能被子配置重新打开）。
  const fakeTelemetry = {
    name: 'fake-telemetry',
    record: () => undefined,
    read: () => [],
    verify: () => ({ state: 'verified' as const, ok: true, legacy: false, chainFieldsMissing: false, count: 0 }),
  };
  const injected = { ...fakeTelemetry, name: 'host' };
  const inputs = {
    workspaceRoot: await workspace(), model: new MockModel(), workbench: false, receipts: false,
    config: { runtimeTelemetry: fakeTelemetry },
  } as const;
  const configured = await AttestKernel.create({ ...inputs, storage: new MemoryStorage() });
  try {
    const overridden = await AttestKernel.create({ ...inputs, storage: new MemoryStorage(), telemetry: injected });
    try {
      assert.equal(overridden.telemetry, injected);
      assert.equal(overridden.config.runtimeTelemetry, injected);
      assert.equal(configured.telemetry, fakeTelemetry);
      assert.equal(configured.config.runtimeTelemetry, fakeTelemetry);
      assert.equal(Object.isFrozen(fakeTelemetry), false);
    } finally {
      await overridden.close();
    }
  } finally {
    await configured.close();
  }
  const off = await AttestKernel.create({
    ...inputs, storage: new MemoryStorage(), telemetry: false,
  });
  try {
    assert.equal(off.capabilities().telemetry, false);
    assert.equal(off.telemetry, undefined);
  } finally {
    await off.close();
  }
});

test('m11-embed-workbench-restart：文件型存储的会话在重启后仍出现在侧边栏', async () => {
  const workspaceRoot = await workspace();
  const baseInput = {
    workspaceRoot,
    storage: new JsonlStorage(join(workspaceRoot, '.attestkern', 'sessions')),
    model: new MockModel(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    receipts: false,
  };
  const first = await AttestKernel.create({ ...baseInput, workbench: false });
  let sessionId = '';
  try {
    sessionId = (await first.runTask('执行一条命令')).sessionId;
  } finally {
    await first.close();
  }

  // 第二个进程（同工作区）用显式 JsonlStorage + 显式工作台：历史会话应由目录扫描发现。
  const second = await AttestKernel.create({ ...baseInput, workbench: true });
  try {
    const base = `http://${second.workbench?.host ?? '127.0.0.1'}:${String(second.workbench?.port ?? 0)}`;
    const sessions = await getJson(`${base}/api/sessions`);
    const rows = sessions['sessions'] as readonly { sessionId: string; source: string }[];
    assert.ok(
      rows.some((row) => row.sessionId === sessionId && row.source === 'discovered'),
      `重启后应发现历史会话（实际 ${JSON.stringify(rows)}）`,
    );
  } finally {
    await second.close();
  }
});

test('m11-embed-receipts-persist：回执跨重启续链，密钥与信任根不变', async () => {
  const workspaceRoot = await workspace();
  const input = {
    workspaceRoot,
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { persist: true, issuerId: 'persist-demo' },
  } as const;

  const first = await AttestKernel.create(input);
  let count = 0;
  let trust: Readonly<Record<string, string>> = {};
  let receiptsPath: string | undefined;
  try {
    await first.runTask('执行一条命令并落回执');
    await first.receipts?.flush();
    count = first.receipts?.chain.length() ?? 0;
    trust = first.receipts?.trustStore() ?? {};
    receiptsPath = first.receipts?.receiptsPath;
    assert.ok(count >= 1);
    assert.ok(receiptsPath !== undefined);
    assert.equal(first.receipts?.persisted, true);
    assert.ok(first.receipts?.keyPath !== undefined);
    const lines = (await readFile(receiptsPath, 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '');
    assert.equal(lines.length, count, '存档行数必须等于链长');
    assert.equal(first.capabilities().receipts?.persisted, true);
  } finally {
    await first.close();
  }

  const second = await AttestKernel.create({
    ...input,
    model: new MockModel(),
    storage: new MemoryStorage(),
  });
  try {
    assert.equal(second.receipts?.chain.length(), count, '重启后必须接管既有链');
    assert.deepEqual(second.receipts?.trustStore(), trust, '同一密钥文件应得到同一信任根');
    await second.runTask('重启后继续执行一条命令');
    await second.receipts?.flush();
    assert.ok((second.receipts?.chain.length() ?? 0) > count, '续链后条数应继续增长');
    const pack = second.receipts?.pack();
    assert.ok(pack !== undefined);
    const verdict = AuditPacks.verify(pack, second.receipts?.trustStore() ?? {});
    assert.equal(verdict.ok, true, `续链后的审计包应复核通过：${JSON.stringify(verdict.problems)}`);
    assert.equal(verdict.signatureChecked, true);
  } finally {
    await second.close();
  }
});

test('m11-embed-receipts-persist-tamper：存档被改后拒绝启动（fail-closed）', async () => {
  const workspaceRoot = await workspace();
  const input = {
    workspaceRoot,
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { persist: true, issuerId: 'tamper-demo' },
  } as const;

  const first = await AttestKernel.create(input);
  let receiptsPath: string | undefined;
  try {
    await first.runTask('执行一条命令');
    await first.receipts?.flush();
    receiptsPath = first.receipts?.receiptsPath;
    assert.ok(receiptsPath !== undefined);
  } finally {
    await first.close();
  }

  const lines = (await readFile(receiptsPath, 'utf8')).split('\n');
  const firstLine = lines[0];
  assert.ok(firstLine !== undefined);
  const receipt = JSON.parse(firstLine) as {
    signature?: { value?: string } | null;
    payload?: { action?: { ok?: boolean } };
  };
  if (receipt.signature !== null && receipt.signature?.value !== undefined) {
    // 篡改必须**确定性生效**：Ed25519 的 S 分量已模 L ⇒ 签名末字节高 4 bit 恒为 0 ⇒
    // base64url 尾两字符以 ~1/16 概率恰为 'AA'——改尾字符会退化成空转（存档原样通过，
    // 判据假警报，2026-11-06 实测 7/120）。改首字符无此退化：首字符是完整 6 bit。
    receipt.signature.value = receipt.signature.value.startsWith('A')
      ? `B${receipt.signature.value.slice(1)}`
      : `A${receipt.signature.value.slice(1)}`;
  } else if (receipt.payload?.action !== undefined) {
    receipt.payload.action.ok = !(receipt.payload.action.ok ?? true);
  }
  lines[0] = JSON.stringify(receipt);
  await writeFile(receiptsPath, `${lines.join('\n')}\n`, 'utf8');

  await assert.rejects(AttestKernel.create(input), /复核失败|续链失败|签名/);
});

test('m11-embed-receipts-persist-keyloss：有签名历史但密钥丢失拒绝启动', async () => {
  const workspaceRoot = await workspace();
  const input = {
    workspaceRoot,
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { persist: true, issuerId: 'keyloss-demo' },
  } as const;

  const first = await AttestKernel.create(input);
  let keyPath: string | undefined;
  try {
    await first.runTask('执行一条命令');
    await first.receipts?.flush();
    keyPath = first.receipts?.keyPath;
    assert.ok(keyPath !== undefined);
  } finally {
    await first.close();
  }
  await unlink(keyPath);

  await assert.rejects(AttestKernel.create(input), /密钥缺失|拒绝新建密钥/);
});

test('m11-embed-execution-certificate：运行级证书自动落盘并可离线复核', async () => {
  const workspaceRoot = await workspace();
  const kernel = await AttestKernel.create({
    workspaceRoot,
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { persist: true, certificates: true, issuerId: 'cert-demo' },
  });
  try {
    const result = await kernel.runTask('执行一条命令并签发运行证书');
    await kernel.receipts?.flush();
    assert.equal(kernel.capabilities().receipts?.certificates, true);
    const directory = kernel.certificatesDir;
    assert.ok(directory !== undefined);
    const signed = JSON.parse(
      await readFile(join(directory, `${result.sessionId}.json`), 'utf8'),
    ) as SignedExecutionCertificate;
    assert.equal(signed.certificate.sessionId, result.sessionId);
    assert.ok(signed.certificate.eventCount > 0);
    assert.equal(signed.certificate.receipt?.issuerId, 'cert-demo');

    const events = await kernel.agent.eventsOf(result.sessionId);
    const trustStore = kernel.receipts?.trustStore() ?? {};
    const binding = kernel.receipts?.chain.summary();
    const verdict = ExecutionCertificates.verify(events, signed, {
      trustStore,
      ...(binding === undefined ? {} : { receipt: binding }),
    });
    assert.equal(verdict.ok, true, `执行证书应复核通过：${JSON.stringify(verdict.problems)}`);

    // 改任意一条事件 ⇒ Merkle 根不符（事件流完整/顺序证明生效）。
    const tampered = events.map((event, index) =>
      index === 0 ? { ...event, payload: { tampered: true } } : event,
    );
    const bad = ExecutionCertificates.verify(tampered, signed, { trustStore });
    assert.equal(bad.ok, false);
    assert.ok(bad.problems.some((problem) => problem.code === 'EVENT_ROOT_MISMATCH'));

    // 显式签发路径与自动落盘同一实现。
    const explicit = await kernel.certificate(result.sessionId);
    assert.equal(
      ExecutionCertificates.verify(events, explicit, { trustStore, ...(binding === undefined ? {} : { receipt: binding }) }).ok,
      true,
    );
  } finally {
    await kernel.close();
  }
});

test('m11-embed-full-audit-bundle：单文件审计包（事件+证书+回执）可离线复核', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { issuerId: 'full-bundle-demo' },
  });
  try {
    const result = await kernel.runTask('执行一条命令');
    await kernel.receipts?.flush();
    const exported = await kernel.exportAuditBundle([result.sessionId]);
    const signed = JSON.parse(await readFile(exported.bundlePath as string, 'utf8')) as SignedAuditBundle;
    const trust = JSON.parse(await readFile(exported.trustPath, 'utf8')) as Record<string, string>;
    const verdict = AuditBundles.verify(signed, { trustStore: trust });
    assert.equal(verdict.ok, true, `单文件审计包应复核通过：${JSON.stringify(verdict.problems)}`);
    assert.equal(signed.bundle.sessions.length, 1);
    assert.equal(signed.bundle.sessions[0]?.sessionId, result.sessionId);
    assert.ok((await readFile(exported.digestPath, 'utf8')).trim().length === 64);

    // 改包内事件 ⇒ Merkle/证书复核失败（整包签名也会失效）。
    const tampered = JSON.parse(JSON.stringify(signed)) as SignedAuditBundle;
    const session = tampered.bundle.sessions[0];
    assert.ok(session !== undefined);
    (session.events as unknown[])[0] = {
      ...(session.events[0] as object),
      payload: { tampered: true },
    };
    assert.equal(AuditBundles.verify(tampered, { trustStore: trust }).ok, false);
  } finally {
    await kernel.close();
  }
});

test('m11-embed-audit-evidence：exportAuditBundle options 可携带外部签名证据信封', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { issuerId: 'evidence-bundle-demo' },
  });
  try {
    const result = await kernel.runTask('执行一条命令');
    await kernel.receipts?.flush();
    const keyPair = generateKeyPairSync('ed25519');
    const exported = await kernel.exportAuditBundle(
      [result.sessionId],
      undefined,
      undefined,
      undefined,
      {
        evidenceSigner: {
          signerId: 'boundary-signer',
          sign: (bytes) => signSync(null, bytes, keyPair.privateKey),
        },
        transparencyAnchor: {
          anchor: async (payloadHashes) => payloadHashes.map((payloadHash) => ({
            payloadHash,
            anchors: [{ kind: 'rekor' as const, value: 'proof', anchoredAt: '2026-12-16T00:00:00Z' }],
          })),
        },
      },
    );
    const signed = JSON.parse(await readFile(exported.bundlePath as string, 'utf8')) as SignedAuditBundle;
    const trust = JSON.parse(await readFile(exported.trustPath, 'utf8')) as Record<string, string>;
    assert.ok(signed.bundle.evidence !== undefined, '显式外部签名器应自动产出绑定审计包核心摘要的证据信封');
    const verdict = AuditBundles.verify(signed, {
      trustStore: trust,
      evidencePolicy: { requireAnchor: true, trustedSigners: ['boundary-signer'] },
      verifyEvidence: (signerId, bytes, signature) =>
        signerId === 'boundary-signer' && verifySync(null, bytes, keyPair.publicKey, signature),
      verifyEvidenceAnchor: (anchor, payloadHash) =>
        anchor.kind === 'rekor' && anchor.value === 'proof' && /^[a-f0-9]{64}$/u.test(payloadHash),
    });
    assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
    const invalidSigner = { signerId: 'boundary-signer', sign: () => new Uint8Array(0) };
    await assert.rejects(kernel.exportAuditBundle([result.sessionId], undefined, undefined, undefined, {
      evidenceSigner: invalidSigner,
    }), /审计包证据签名失败/);
    const offline = await kernel.exportAuditBundle([result.sessionId], undefined, undefined, undefined, {
      evidenceSigner: invalidSigner,
      evidence: signed.bundle.evidence,
      transparencyAnchor: { anchor: async () => Promise.reject(new Error('offline')) },
    });
    const retained = JSON.parse(await readFile(offline.bundlePath as string, 'utf8')) as SignedAuditBundle;
    assert.deepEqual(retained.bundle.evidence, signed.bundle.evidence);
    assert.equal(retained.bundle.exportedAt, signed.bundle.exportedAt);
    assert.equal(AuditBundles.verify(retained, {
      trustStore: trust,
      evidencePolicy: { requireAnchor: true, trustedSigners: ['boundary-signer'] },
      verifyEvidence: (_id, bytes, signature) => verifySync(null, bytes, keyPair.publicKey, signature),
      verifyEvidenceAnchor: (anchor) => anchor.value === 'proof',
    }).ok, true);
    for (const payload of ['{', '{}', signed.bundle.evidence.payload.replace(result.sessionId, 'another-session')]) {
      await assert.rejects(kernel.exportAuditBundle([result.sessionId], undefined, undefined, undefined, {
        evidence: { ...signed.bundle.evidence, payload },
      }), /预签证据与当前审计包不匹配/);
    }
  } finally {
    await kernel.close();
  }
});

test('m11-embed-full-audit-bundle-multi：多会话共享 issuer 链时证书绑定的是全局链前缀', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { issuerId: 'multi-bundle-demo' },
  });
  try {
    const first = await kernel.runTask('执行一条命令');
    const second = await kernel.runTask('再执行一条命令');
    await kernel.receipts?.flush();
    const exported = await kernel.exportAuditBundle([first.sessionId, second.sessionId]);
    const signed = JSON.parse(await readFile(exported.bundlePath as string, 'utf8')) as SignedAuditBundle;
    const trust = JSON.parse(await readFile(exported.trustPath, 'utf8')) as Record<string, string>;
    assert.equal(signed.bundle.sessions.length, 2);
    assert.ok((signed.bundle.receipts?.length ?? 0) >= 1, '全局链应随包导出');
    const verdict = AuditBundles.verify(signed, { trustStore: trust });
    assert.equal(verdict.ok, true, `多会话审计包应复核通过：${JSON.stringify(verdict.problems)}`);
  } finally {
    await kernel.close();
  }
});

test('m11-embed-disclosure-pack：只披露子集事件仍可离线复核，未选事件不出包', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { issuerId: 'disclosure-demo' },
  });
  try {
    const result = await kernel.runTask('执行一条命令');
    await kernel.receipts?.flush();
    const events = await kernel.agent.eventsOf(result.sessionId);
    assert.ok(events.length >= 2, '披露用例需要至少两条事件');
    const keep = [0, events.length - 1];
    const exported = await kernel.exportDisclosurePack([
      { sessionId: result.sessionId, indices: keep },
    ]);
    const signed = JSON.parse(await readFile(exported.packPath, 'utf8')) as SignedDisclosurePack;
    const trust = JSON.parse(await readFile(exported.trustPath, 'utf8')) as Record<string, string>;

    // 最小披露：只有选中的事件出包（首尾各一条），中间事件不存在于交付物。
    const session = signed.pack.sessions[0];
    assert.ok(session !== undefined);
    assert.equal(signed.pack.sessions.length, 1);
    assert.deepEqual(
      session.disclosed.map((entry) => entry.event.id),
      keep.map((index) => events[index]!.id),
    );
    assert.ok(session.certificate.eventCount === events.length);

    // 第三方离线复核：子集事件 + 包含证明 + 回执前缀 + 整包签名。
    const verdict = DisclosurePacks.verify(signed, { trustStore: trust });
    assert.equal(verdict.ok, true, `披露包应复核通过：${JSON.stringify(verdict.problems)}`);
    assert.equal(exported.digest.length, 64);

    // 改任一披露事件 ⇒ 包含证明失效（完整性承诺不因最小披露而松动）。
    const tampered = JSON.parse(JSON.stringify(signed)) as SignedDisclosurePack;
    const tamperedSession = tampered.pack.sessions[0];
    assert.ok(tamperedSession !== undefined);
    (tamperedSession.disclosed as unknown[])[0] = {
      ...(tamperedSession.disclosed[0] as object),
      event: { ...(tamperedSession.disclosed[0]!.event as object), payload: { tampered: true } },
    };
    assert.equal(DisclosurePacks.verify(tampered, { trustStore: trust }).ok, false);
  } finally {
    await kernel.close();
  }
});

test('m11-embed-audit-bundle：导出 pack/trust/summary 三件套并可离线复核', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { issuerId: 'bundle-demo' },
  });
  try {
    await kernel.runTask('执行一条命令');
    await kernel.receipts?.flush();
    const bundle = await kernel.receipts?.exportBundle();
    assert.ok(bundle !== undefined);
    const pack = JSON.parse(await readFile(bundle.packPath, 'utf8')) as AuditPack;
    const trust = JSON.parse(await readFile(bundle.trustPath, 'utf8')) as Record<string, string>;
    assert.ok(bundle.summaryPath !== undefined);
    const summary = JSON.parse(await readFile(bundle.summaryPath, 'utf8'));
    const verdict = AuditPacks.verify(pack, trust, summary);
    assert.equal(verdict.ok, true, `三件套应复核通过：${JSON.stringify(verdict.problems)}`);
    assert.equal(verdict.signatureChecked, true);
    assert.equal(verdict.receiptCount, kernel.receipts?.chain.length());
  } finally {
    await kernel.close();
  }
});

test('m20-embed-audit-delivery：exportAuditBundle 交付模式（gzip+口令+分片）落盘且 CLI 零出网复核', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: await workspace(),
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: { issuerId: 'delivery-embed-demo' },
  });
  try {
    const result = await kernel.runTask('执行一条命令');
    await kernel.receipts?.flush();
    const dir = await workspace();
    const exported = await kernel.exportAuditBundle([result.sessionId], dir, {
      gzip: true,
      passphrase: 'embed-passphrase',
      shardBytes: 512,
    });
    assert.ok(exported.manifestPath !== undefined, '交付模式应写 manifest.json');
    assert.ok(exported.bundlePath === undefined, '交付模式不再写裸 bundle.json');
    assert.ok((exported.partPaths?.length ?? 0) > 1, '小分片应切出多片');
    assert.equal(exported.delivery?.encrypted, true);
    assert.ok((exported.partPaths ?? []).every((p) => p.startsWith(exported.directory)));

    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(
      process.execPath,
      [
        'scripts/verifyBundle.ts',
        exported.manifestPath as string,
        exported.trustPath,
        '--passphrase=embed-passphrase',
      ],
      { encoding: 'utf8' },
    );
    assert.match(out, /复核通过/);
  } finally {
    await kernel.close();
  }
});
