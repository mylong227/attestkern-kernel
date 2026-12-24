/**
 * wave6 / cov-v：MCP serve 装配器、SDK 探测、门禁工具端口。
 *
 * 全部注入假探测/假启动器/假工具端口；不 spawn、不联网、不碰真实 stdio。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { GatedToolPort } from '../../../../src/protocols/mcpBridge/gatedToolPort.ts';
import { mcpSdkProbe } from '../../../../src/protocols/mcpBridge/mcpSdkProbe.ts';
import { McpServeRunner } from '../../../../src/protocols/mcpBridge/mcpServeRunner.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import type { McpServeOptions } from '../../../../src/protocols/mcpBridge/mcpServeRunner/mcpServeOptions.ts';
import type { McpServeResult } from '../../../../src/protocols/mcpBridge/mcpServeRunner/mcpServeResult.ts';
import type { McpSdkProbeResult } from '../../../../src/protocols/mcpBridge/mcpSdkProbe/mcpSdkProbeResult.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolGateLike } from '../../../../src/protocols/mcpBridge/gatedToolPort/toolGateLike.ts';
import type { HostFacade } from '../../../../src/contracts/ports/host/hostFacade.ts';
import { testHost } from '../../../fixtures/testHost.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-v-mcp-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  for (let index = 0; index < 200; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`等待超时：${label}`);
};

/** 只实现必选成员的假工具端口。 */
class MinimalTools implements ToolPort {
  public name: string = 'minimal';
  public list(): readonly ToolDefinition[] {
    return [{ name: 'echo', description: 'echo', parameters: { type: 'object', properties: {} } }];
  }
  public async execute(call: ToolCall): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: 'inner' };
  }
}

/** 带可选成员的假工具端口。 */
class FullTools extends MinimalTools {
  public directCalls = 0;
  public unregisterCalls = 0;
  public constructor() {
    super();
    this.name = 'full';
  }
  public listDirect(): readonly ToolDefinition[] {
    this.directCalls += 1;
    return this.list();
  }
  public unregister(_name: string): boolean {
    this.unregisterCalls += 1;
    return true;
  }
}

const context: ToolContext = { sessionId: 'cov-v-gated', workspaceRoot: '.' };

const callOf = (): ToolCall => ({ id: 'c1', name: 'echo', arguments: {} });

/** 放行门禁桩（GatedToolPort / serve 选项现在都必须显式给门禁）。 */
const allowGate: ToolGateLike = { gate: async () => undefined };

const probeOf = (extra: Partial<McpSdkProbeResult> = {}): McpSdkProbeResult => ({
  available: true,
  modules: [],
  version: '2.4.0',
  ...extra,
});

interface Harness {
  readonly selected: McpServeResult[];
  readonly fallbackCalls: McpServeOptions[];
  readonly sdkCalls: string[];
  readonly writes: string[];
  readonly deps: MutableDeps;
  readonly options: McpServeOptions;
}

interface MutableDeps {
  host?: HostFacade | undefined;
  probe?: (() => Promise<McpSdkProbeResult>) | undefined;
  createSdkServer?: ((tools: ToolPort, info: { readonly name: string; readonly version: string }, sessionId?: string) => Promise<void>) | undefined;
  createFallbackServer?: ((options: McpServeOptions) => void) | undefined;
  write?: ((text: string) => void) | undefined;
}

const harnessOf = (probe: McpSdkProbeResult, options: Partial<McpServeOptions> = {}): Harness => {
  const selected: McpServeResult[] = [];
  const fallbackCalls: McpServeOptions[] = [];
  const sdkCalls: string[] = [];
  const writes: string[] = [];
  const deps: MutableDeps = {
    host: testHost,
    probe: async () => probe,
    createSdkServer: async (_tools, _info, sessionId) => {
      sdkCalls.push(sessionId ?? '');
    },
    createFallbackServer: (serveOptions) => {
      fallbackCalls.push(serveOptions);
    },
    write: (text) => writes.push(text),
  };
  return {
    selected,
    fallbackCalls,
    sdkCalls,
    writes,
    deps,
    options: { tools: new MinimalTools(), context, gate: allowGate, ...options },
  };
};

const start = async (harness: Harness): Promise<void> => {
  const runner = new McpServeRunner(harness.deps);
  void runner.run(harness.options, (result) => harness.selected.push(result));
  await waitFor(() => harness.selected.length > 0, 'onSelect');
};

test('McpServeRunner：SDK 不可用 ⇒ fallback 并把 gate 提为回退门禁', async () => {
  const gate: ToolGateLike = { gate: async () => undefined };
  const harness = harnessOf({ available: false, modules: [], reason: '未安装' }, { gate });
  harness.deps.createSdkServer = undefined;
  await start(harness);
  assert.equal(harness.selected[0]?.mode, 'fallback');
  assert.match(harness.selected[0]?.detail ?? '', /未安装/u);
  assert.equal(harness.fallbackCalls[0]?.fallbackGate, gate);
  assert.equal(harness.writes.length, 1);
});

test('McpServeRunner：显式 v2 ⇒ custom-v2；auto 且 SDK 不支持现代 ⇒ custom-v2', async () => {
  const explicit = harnessOf(probeOf({ supportedProtocolVersions: ['2025-11-25'] }), { protocol: 'v2' });
  await start(explicit);
  assert.equal(explicit.selected[0]?.mode, 'custom-v2');
  assert.match(explicit.selected[0]?.detail ?? '', /2026-07-28/u);

  const auto = harnessOf(probeOf({ protocolVersion: '2025-11-25' }));
  await start(auto);
  assert.equal(auto.selected[0]?.mode, 'custom-v2');
});

test('McpServeRunner：注入 skills/tasks/cta/inputRequired ⇒ 强制 custom-v2', async () => {
  const harness = harnessOf(probeOf({ supports20260728: true }), {
    skills: { list: () => [], get: () => undefined } as unknown as NonNullable<McpServeOptions['skills']>,
  });
  await start(harness);
  assert.equal(harness.selected[0]?.mode, 'custom-v2');
});

test('McpServeRunner：SDK 原生支持现代 ⇒ sdk 模式并以 GatedToolPort 包装', async () => {
  const gate: ToolGateLike = { gate: async () => undefined };
  const harness = harnessOf(
    probeOf({ supports20260728: true, supportedProtocolVersions: ['2026-07-28'] }),
    { protocol: 'sdk', gate, serverInfo: { name: 'srv', version: '1' } },
  );
  await start(harness);
  assert.equal(harness.selected[0]?.mode, 'sdk');
  assert.deepEqual(harness.selected[0]?.protocolVersions, ['2026-07-28']);
  assert.equal(harness.sdkCalls[0], context.sessionId);
});

test('McpServeRunner：SDK 启动抛错 ⇒ fallback 并带原因；support 列表为空 ⇒ unknown 版本', async () => {
  const failing = harnessOf(probeOf({ supports20260728: true }), { protocol: 'sdk' });
  failing.deps.createSdkServer = async () => {
    throw new Error('stdio 打不开');
  };
  await start(failing);
  assert.equal(failing.selected[0]?.mode, 'fallback');
  assert.match(failing.selected[0]?.detail ?? '', /SDK 启动失败/u);

  const unknown = harnessOf(probeOf({ supportedProtocolVersions: [] }), { protocol: 'sdk' });
  await start(unknown);
  assert.equal(unknown.selected[0]?.mode, 'custom-v2');
  assert.deepEqual(unknown.selected[0]?.protocolVersions, ['2026-07-28']);
});

test('McpServeRunner：ATTESTKERN_MCP_SERVE_PROTOCOL=v2 环境覆盖（选项缺省）', async () => {
  const harness = harnessOf(probeOf({ supports20260728: true }));
  await KernelEnv.withSnapshot(
    { ...KernelEnv.current(), [ENV.mcpServeProtocol]: 'v2' },
    async () => {
      const runner = new McpServeRunner({ ...harness.deps, probe: async () => probeOf({ supports20260728: true }) });
      void runner.run(harness.options, (result) => harness.selected.push(result));
      await waitFor(() => harness.selected.length > 0, '环境覆盖选择');
    },
  );
  assert.equal(harness.selected[0]?.mode, 'custom-v2');
});

test('McpSdkProbe：真实探测可用；私有辅助对缺包/坏 JSON 的 fail-soft', () => {
  const temp = makeTempDir();
  const brokenJson = join(temp, 'package.json');
  writeFileSync(brokenJson, '{not-json', 'utf8');
  const noVersion = join(temp, 'no-version.json');
  writeFileSync(noVersion, JSON.stringify({ name: 'x' }), 'utf8');

  const priv = mcpSdkProbe as unknown as {
    load(specifier: string): Promise<{ readonly ok: boolean }>;
    versionOfPackage(name: string): string | undefined;
    manifest(path: string): { readonly name?: unknown; readonly version?: unknown } | undefined;
    assemble(
      modules: readonly { readonly specifier: string; readonly ok: boolean; readonly reason?: string }[],
      version: string | undefined,
      protocol: { readonly current?: string; readonly supported?: readonly string[] },
    ): McpSdkProbeResult;
  };
  return mcpSdkProbe.check().then(async (result) => {
    assert.equal(result.available, true);
    assert.ok(typeof result.version === 'string');
    const missingModule = await priv.load('attestkern-cov-v-package-that-does-not-exist');
    assert.equal(missingModule.ok, false);
    assert.equal(priv.versionOfPackage('attestkern-cov-v-package-that-does-not-exist'), undefined);
    assert.equal(priv.manifest(brokenJson)?.name, undefined);
    assert.equal(priv.manifest(brokenJson)?.version, undefined);
    assert.equal(priv.manifest(noVersion)?.version, undefined);

    const notInstalled = priv.assemble(
      [{ specifier: 'a', ok: false }],
      undefined,
      {},
    );
    assert.equal(notInstalled.available, false);
    assert.match(notInstalled.reason ?? '', /未安装.*未知原因/u);
    const installed = priv.assemble([{ specifier: 'b', ok: false, reason: 'boom' }], '1.0.0', {
      supported: ['2025-11-25'],
    });
    assert.match(installed.reason ?? '', /已安装.*boom/u);
    assert.equal(installed.supports20260728, false);

    const modern = priv.assemble([], '2.4.0', {
      current: '2026-07-28',
      supported: ['2026-07-28'],
    });
    assert.equal(modern.available, true);
    assert.equal(modern.protocolVersion, '2026-07-28');
    assert.deepEqual(modern.supportedProtocolVersions, ['2026-07-28']);
    assert.equal(modern.supports20260728, true);

    const withoutSupported = priv.assemble([], '2.4.0', { current: '2025-11-25' });
    assert.equal(withoutSupported.available, true);
    assert.equal('supportedProtocolVersions' in withoutSupported, false);
    assert.equal(withoutSupported.supports20260728, false);
  });
});

test('GatedToolPort：透传可选成员与门禁拒绝/放行', async () => {
  const minimal = new MinimalTools();
  const minimalGated = new GatedToolPort(minimal, allowGate);
  assert.equal(minimalGated.name, 'minimal+gated');
  assert.equal(minimalGated.list().length, 1);
  assert.equal(minimalGated.listDirect().length, 1, '内层无 listDirect ⇒ 回落 list');
  assert.equal(minimalGated.unregister('echo'), false, '内层无 unregister ⇒ false');
  assert.equal((await minimalGated.execute(callOf(), context)).output, 'inner');

  const full = new FullTools();
  const allowed = new GatedToolPort(full, allowGate);
  assert.equal(allowed.listDirect().length, 1);
  assert.equal(full.directCalls, 1);
  assert.equal(allowed.unregister('echo'), true);
  assert.equal(full.unregisterCalls, 1);

  const denial: ToolResult = { callId: 'c1', ok: false, error: 'denied' };
  const gate: ToolGateLike = { gate: async () => denial };
  const gated = new GatedToolPort(full, gate);
  assert.deepEqual(await gated.execute(callOf(), context), denial);

  let seen = '';
  const passing: ToolGateLike = {
    gate: async (call, sessionId) => {
      seen = `${call.name}:${sessionId}`;
      return undefined;
    },
  };
  assert.equal((await new GatedToolPort(full, passing).execute(callOf(), context)).output, 'inner');
  assert.equal(seen, 'echo:cov-v-gated');
});
