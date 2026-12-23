/**
 * 覆盖率收口（attestkern-400a / protocols）：`McpHttp` 纯静态辅助的剩余分支。
 *
 * 直接调用公共静态方法构造边缘形状：`_meta` 版本取值、无 id 通知带 params 的归一化、
 * 头一致性校验里的「响应消息跳过」与「tools/call 无 params」。
 */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { describe, test } from 'vitest';

import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import { McpHttp } from '../../../../src/protocols/mcp/mcpHttpSupport/mcpHttp.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

/** 伪造的入站请求（只需要 headers）。 */
const requestOf = (headers: Record<string, string>): IncomingMessage =>
  ({ headers }) as unknown as IncomingMessage;

describe('McpHttp：版本与归一化边缘', () => {
  test('metaVersionOf：params 非对象/缺 _meta/版本非字符串 → undefined', () => {
    const withScalarParams = {
      jsonrpc: '2.0',
      method: 'tools/list',
      params: 'scalar',
    } as unknown as RpcMessage;
    assert.equal(McpHttp.metaVersionOf(withScalarParams), undefined);

    const withArrayParams = {
      jsonrpc: '2.0',
      method: 'tools/list',
      params: [1, 2],
    } as unknown as RpcMessage;
    assert.equal(McpHttp.metaVersionOf(withArrayParams), undefined);

    const withPlainMeta = {
      jsonrpc: '2.0',
      method: 'tools/list',
      params: { _meta: { [McpProtocol.META_PROTOCOL_VERSION]: 42 } },
    } as unknown as RpcMessage;
    assert.equal(McpHttp.metaVersionOf(withPlainMeta), undefined);
  });

  test('normalizeHttpMessages：无 id 通知携带 params 时保留 params', () => {
    const messages = McpHttp.normalizeHttpMessages({
      jsonrpc: '2.0',
      method: McpProtocol.NOTIFICATION_INITIALIZED,
      params: {},
    });
    assert.equal(messages?.length, 1);
    assert.deepEqual(messages?.[0], {
      jsonrpc: '2.0',
      method: McpProtocol.NOTIFICATION_INITIALIZED,
      params: {},
    });
  });
});

describe('McpHttp：头一致性校验的边缘消息', () => {
  test('响应消息（无 method）在头校验中被跳过', () => {
    const response = { jsonrpc: '2.0', id: 1, result: {} } as unknown as RpcMessage;
    const failure = McpHttp.headerMismatchOf(requestOf({}), [response], false);
    assert.equal(failure, undefined);
  });

  test('tools/call 无 params：Mcp-Name 头与缺省 name 不一致 → 头不一致', () => {
    const call = {
      jsonrpc: '2.0',
      id: 2,
      method: McpProtocol.METHOD_TOOLS_CALL,
    } as unknown as RpcMessage;
    const failure = McpHttp.headerMismatchOf(requestOf({ 'mcp-name': 'echo' }), [call], false);
    assert.equal(failure?.code, McpProtocol.ERROR_HEADER_MISMATCH);
  });
});
