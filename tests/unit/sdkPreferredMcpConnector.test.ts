/**
 * 单元测试：MCP「SDK 优先、手写回退」连接器的三条路径。
 *
 * 关键纪律：stdio 失败可回退且必须留痕；url 形态失败**不得**回退到只支持 stdio 的手写实现
 * （那会把真错误埋进假错误里）；SDK 成功时不得触碰回退实现。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SdkPreferredMcpConnector } from '../../src/kernel/adapters/mcp/sdkPreferredMcpConnector.ts';
import type {
  McpConnectionHandle,
  McpConnectorPort,
} from '../../src/contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpClientPort } from '../../src/contracts/ports/mcp/mcpClientPort.ts';
import type { McpInitializeResult } from '../../src/contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpServerConfig } from '../../src/contracts/ports/mcp/mcpServerConfig.ts';

/** 构造一个只用于身份断言的最小连接句柄。 */
const handleOf = (tag: string): McpConnectionHandle => ({
  client: { tag } as unknown as McpClientPort,
  info: {} as McpInitializeResult,
  close: () => undefined,
});

/** 记录调用次数的假连接器。 */
class FakeConnector implements McpConnectorPort {
  public calls = 0;
  private readonly fail: boolean;
  private readonly tag: string;

  public constructor(tag: string, fail = false) {
    this.tag = tag;
    this.fail = fail;
  }

  public async connect(
    _server: McpServerConfig,
    _timeoutMs?: number,
  ): Promise<McpConnectionHandle> {
    this.calls += 1;
    if (this.fail) {
      throw new Error(`${this.tag} failed`);
    }
    return handleOf(this.tag);
  }
}

test('sdk-preferred-mcp: SDK 成功时不触碰回退实现', async () => {
  const sdk = new FakeConnector('sdk');
  const fallback = new FakeConnector('fallback');
  const connector = new SdkPreferredMcpConnector({ sdk, fallback, write: () => undefined });

  const handle = await connector.connect({ name: 'local', command: 'node' });
  assert.equal((handle.client as unknown as { tag: string }).tag, 'sdk');
  assert.equal(sdk.calls, 1);
  assert.equal(fallback.calls, 0);
});

test('sdk-preferred-mcp: stdio 形态 SDK 失败 ⇒ 回退手写并留痕', async () => {
  const sdk = new FakeConnector('sdk', true);
  const fallback = new FakeConnector('fallback');
  const notices: string[] = [];
  const connector = new SdkPreferredMcpConnector({
    sdk,
    fallback,
    write: (text) => notices.push(text),
  });

  await connector.connect({ name: 'local', command: 'node' });
  assert.equal(fallback.calls, 1);
  assert.equal(notices.length, 1);
  assert.match(notices[0] ?? '', /回落手写实现/u);
});

test('sdk-preferred-mcp: url 形态 SDK 失败 ⇒ 原样抛出，不回退', async () => {
  const sdk = new FakeConnector('sdk', true);
  const fallback = new FakeConnector('fallback');
  const connector = new SdkPreferredMcpConnector({ sdk, fallback, write: () => undefined });

  await assert.rejects(() => connector.connect({ name: 'remote', url: 'https://example.com' }), /sdk failed/u);
  assert.equal(fallback.calls, 0);
});
