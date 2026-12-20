/**
 * wave7 / cov-x：`McpServeRunner` 的实现选择与回退路径。
 *
 * SDK 包与适配器全部 **mock**：本用例只验证「选择 → 上报 → 起服务」的接线，
 * 不加载真实 SDK、不启动 stdio 常驻进程（run 返回的 never Promise 不 await）。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { McpServeResult } from '../../../../src/protocols/mcpBridge/mcpServeRunner.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolGateLike } from '../../../../src/protocols/mcpBridge/gatedToolPort/toolGateLike.ts';
import { McpServeRunner } from '../../../../src/protocols/mcpBridge/mcpServeRunner.ts';

vi.mock('@modelcontextprotocol/server/stdio', () => ({
  StdioServerTransport: class FakeStdioTransport {},
}));

const lineState = vi.hoisted(() => ({
  last: undefined as undefined | { onGone?: () => void },
}));

vi.mock('../../../../src/kernel/transport/lineTransport.ts', () => ({
  LineTransport: class FakeLineTransport {
    public onGone: (() => void) | undefined;

    public constructor() {
      lineState.last = this as unknown as { onGone?: () => void };
    }

    public setOnAllClientsGone(callback: () => void): void {
      this.onGone = callback;
    }

    public onMessage(): void {}

    public send(): void {}

    public deliver(): void {}
  },
}));

vi.mock('../../../../src/protocols/mcpBridge/sdkMcpServerAdapter.ts', () => ({
  SdkMcpServerAdapter: class FakeSdkServer {
    public async connectTransport(): Promise<void> {
      // 真实 SDK 的连接在 mock 中立即就绪。
    }
  },
}));

const tools: ToolPort = {
  name: 'cov-x-serve-tools',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

const context = { sessionId: 'cov-x-serve', workspaceRoot: '.' };

/** 放行门禁桩（`McpServeOptions.gate` 现在必填）。 */
const allowGate: ToolGateLike = { gate: async () => undefined };

const waitForSelection = async (selections: McpServeResult[]): Promise<void> => {
  for (let index = 0; index < 100; index += 1) {
    if (selections.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待实现选择上报超时');
};

test('McpServeRunner：SDK 可用时走 SDK 并如实上报实际协议版本', async () => {
  const selections: McpServeResult[] = [];
  const messages: string[] = [];
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({
      available: true,
      version: '2.0.0',
      protocolVersion: '2025-11-25',
      supportedProtocolVersions: ['2025-11-25'],
      supports20260728: false,
    }) as never,
    write: (text: string) => messages.push(text),
  });
  void runner
    .run({ protocol: 'sdk', tools, context, gate: allowGate }, (result) => selections.push(result))
    .catch(() => undefined);
  await waitForSelection(selections);
  assert.equal(selections[0]?.mode, 'custom-v2');
  assert.deepEqual(selections[0]?.protocolVersions, ['2026-07-28']);
  assert.ok(messages.some((message) => message.includes('改用内置最新版实现')));
});

test('McpServeRunner：SDK 启动失败时回退内置实现并说明原因', async () => {
  const selections: McpServeResult[] = [];
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: true, version: '2.0.0', supports20260728: true }) as never,
    createSdkServer: async () => {
      throw new Error('starter-boom');
    },
    write: () => undefined,
  });
  void runner
    .run({ protocol: 'auto', tools, context, gate: allowGate }, (result) => selections.push(result))
    .catch(() => undefined);
  await waitForSelection(selections);
  assert.equal(selections[0]?.mode, 'fallback');
  assert.match(selections[0]?.detail ?? '', /SDK 启动失败: starter-boom/u);
});

test('McpServeRunner：SDK 不可用时回落内置 stdio 实现并打印原因', async () => {
  const selections: McpServeResult[] = [];
  const messages: string[] = [];
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: false, reason: 'SDK 缺失' }) as never,
    write: (text: string) => messages.push(text),
  });
  void runner
    .run({ protocol: 'auto', tools, context, gate: allowGate }, (result) => selections.push(result))
    .catch(() => undefined);
  await waitForSelection(selections);
  assert.equal(selections[0]?.mode, 'fallback');
  assert.equal(selections[0]?.detail, 'SDK 缺失');
  assert.ok(messages.some((message) => message.includes('SDK 不可用')));
  for (let index = 0; index < 100 && lineState.last === undefined; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.notEqual(lineState.last, undefined, '内置 stdio 传输已装配');
  // EOF 回调：stdio 对端关闭即收场（本进程内用 spy 拦截 exit，不真的退出测试进程）。
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  let exitCalls: readonly unknown[][] = [];
  try {
    lineState.last?.onGone?.();
    exitCalls = [...exitSpy.mock.calls];
  } finally {
    exitSpy.mockRestore();
  }
  assert.equal(exitCalls.length, 1);
  assert.deepEqual(exitCalls[0], [0]);
});
