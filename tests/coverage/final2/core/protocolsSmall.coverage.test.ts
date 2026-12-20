/**
 * 覆盖率补测（final2 / protocols）：MCP 工具描述映射 / 协议构造器 / 工具清单固定 / 请求 `_meta`。
 *
 * 覆盖目标：
 *  - `McpToolMapper.toDefinition`：`inputSchema.properties` 缺失时回退空对象；
 *  - `McpProtocol.toolResult`：输出缺失（空文本）与失败两条；
 *  - `McpProtocol.discoverResult`：全部缺省 / 全部显式两侧；
 *  - `McpToolIntegrity.check`：首次固定、同指纹、描述变更拒绝、schema 变更明细；
 *  - `McpStatelessRequestMeta.build`：trace 传播关闭 / 显式对象 / 函数 / ALS 当前载体 /
 *    Logger trace / 根载体，以及能力显式声明与输入回路推导。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Logger } from '../../../../src/kernel/util/logger.ts';
import { McpProtocol, mcpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpStatelessRequestMeta } from '../../../../src/protocols/mcp/mcpStatelessRequestMeta.ts';
import { McpToolIntegrity } from '../../../../src/protocols/mcp/mcpToolIntegrity.ts';
import { McpToolMapper } from '../../../../src/protocols/mcp/mcpToolMapper.ts';
import { McpTraceContext } from '../../../../src/protocols/mcp/mcpTraceContext.ts';
import type { McpToolDescriptor } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { testHost } from '../../../fixtures/testHost.ts';

const descriptorOf = (overrides: Partial<McpToolDescriptor> & { readonly name: string }): McpToolDescriptor =>
  ({
    description: '',
    inputSchema: { type: 'object' },
    ...overrides,
  }) as McpToolDescriptor;

test('McpToolMapper.toDefinition：inputSchema.properties 缺失时回退空对象', () => {
  const mapper = new McpToolMapper();
  const definition = mapper.toDefinition(descriptorOf({ name: 'echo' }));
  assert.deepEqual(definition.parameters['properties'], {});
  assert.deepEqual(definition.parameters['required'], []);

  const withProps = mapper.toDefinition(
    descriptorOf({
      name: 'echo',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q', 'q', 7 as unknown as string, ''] },
    }),
  );
  assert.deepEqual(withProps.parameters['properties'], { q: { type: 'string' } });
  assert.deepEqual(withProps.parameters['required'], ['q']);

  const descriptor = mapper.toDescriptor({ name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } });
  assert.deepEqual(descriptor.inputSchema.required, []);
  assert.deepEqual(descriptor.inputSchema.properties, {});
});

test('McpProtocol.toolResult：输出缺失回退空文本，失败走 isError', () => {
  assert.deepEqual(mcpProtocol.toolResult(undefined, undefined), { content: [{ type: 'text', text: '' }], isError: false });
  assert.deepEqual(mcpProtocol.toolResult('out', undefined), { content: [{ type: 'text', text: 'out' }], isError: false });
  assert.deepEqual(mcpProtocol.toolResult('ignored', 'boom'), { content: [{ type: 'text', text: 'boom' }], isError: true });
});

test('McpProtocol.discoverResult：缺省与显式缓存/说明两侧', () => {
  const defaults = mcpProtocol.discoverResult({ name: 'srv', version: '1.0.0' });
  assert.deepEqual(defaults['supportedVersions'], [...McpProtocol.SUPPORTED_VERSIONS]);
  assert.deepEqual(defaults['capabilities'], { tools: {}, resources: {}, prompts: {} });
  assert.equal(defaults['ttlMs'], 300_000);
  assert.equal(defaults['cacheScope'], 'public');
  assert.equal('instructions' in defaults, false);

  const explicit = mcpProtocol.discoverResult(
    { name: 'srv', version: '1.0.0' },
    { supportedVersions: ['x'], capabilities: { tools: {} }, instructions: 'hi', cache: { ttlMs: 1, cacheScope: 'private' } },
  );
  assert.deepEqual(explicit['supportedVersions'], ['x']);
  assert.equal(explicit['instructions'], 'hi');
  assert.equal(explicit['ttlMs'], 1);
  assert.equal(explicit['cacheScope'], 'private');
});

test('McpToolIntegrity：首次固定 / 同指纹 / 描述与 schema 变更', () => {
  const integrity = new McpToolIntegrity(testHost);
  const first = integrity.check('srv', [descriptorOf({ name: 'echo', description: 'a' })], false);
  assert.deepEqual(first, { ok: true, changed: false, previous: undefined, current: first.current, changedTools: [] });

  const same = integrity.check('srv', [descriptorOf({ name: 'echo', description: 'a' })], false);
  assert.equal(same.ok, true);
  assert.equal(same.changed, false);

  const changedDescription = integrity.check('srv', [descriptorOf({ name: 'echo', description: 'b' })], false);
  assert.equal(changedDescription.ok, false);
  assert.equal(changedDescription.changed, true);
  assert.deepEqual(changedDescription.changedTools, ['echo']);

  const changedSchema = integrity.check(
    'srv',
    [descriptorOf({ name: 'echo', description: 'b', inputSchema: { type: 'object', properties: { q: {} } } })],
    true,
  );
  assert.equal(changedSchema.ok, true, '显式允许变更后重新基线');
  assert.deepEqual(changedSchema.changedTools, ['echo']);
});

test('McpToolIntegrity.fingerprintOf：缺描述/schema 与同名工具稳定', () => {
  const bare = { name: 'x' } as unknown as McpToolDescriptor;
  const withoutFields = { name: 'x' } as unknown as McpToolDescriptor;
  assert.equal(McpToolIntegrity.fingerprintOf([bare]), McpToolIntegrity.fingerprintOf([withoutFields]));
  const duplicated = McpToolIntegrity.fingerprintOf([descriptorOf({ name: 'same', description: 'a' }), descriptorOf({ name: 'same', description: 'b' })]);
  assert.equal(duplicated.length, 64);
  // 覆盖 sort 比较器的「小于」「大于」「相等」三支。
  assert.equal(McpToolIntegrity.fingerprintOf([descriptorOf({ name: 'a' }), descriptorOf({ name: 'b' })]).length, 64);
  assert.equal(McpToolIntegrity.fingerprintOf([descriptorOf({ name: 'b' }), descriptorOf({ name: 'a' })]).length, 64);
});

test('McpToolIntegrity.check：缺描述/schema 的清单也能固定', () => {
  const integrity = new McpToolIntegrity(testHost);
  const bare = { name: 'x' } as unknown as McpToolDescriptor;
  const first = integrity.check('bare', [bare], false);
  assert.equal(first.ok, true);
  const again = integrity.check('bare', [bare], false);
  assert.equal(again.ok, true);
});

test('McpStatelessRequestMeta：trace 传播关闭 / 显式对象 / 函数 / ALS / Logger / 根', () => {
  const root = new McpStatelessRequestMeta({ tracePropagation: false }).build();
  assert.equal(McpProtocol.META_TRACEPARENT in root, false);

  const explicit = new McpStatelessRequestMeta({ trace: { traceparent: 'x' } }).build();
  assert.equal(typeof explicit[McpProtocol.META_TRACEPARENT], 'string');

  const fromFn = new McpStatelessRequestMeta({ trace: () => ({ traceparent: 'y' }) }).build();
  assert.equal(typeof fromFn[McpProtocol.META_TRACEPARENT], 'string');

  const inAls = McpTraceContext.run({ traceparent: 'z' }, () => new McpStatelessRequestMeta({}).build());
  assert.equal(typeof inAls[McpProtocol.META_TRACEPARENT], 'string');

  const inLogger = new Logger().withTrace('trace-abc', () =>
    new McpStatelessRequestMeta({ currentTrace: () => Logger.currentTrace() }).build(),
  );
  assert.equal(typeof inLogger[McpProtocol.META_TRACEPARENT], 'string');

  const rootCarrier = new McpStatelessRequestMeta({}).build();
  assert.equal(typeof rootCarrier[McpProtocol.META_TRACEPARENT], 'string');
});

test('McpStatelessRequestMeta：能力显式声明优先，否则按输入回路推导', () => {
  const explicit = new McpStatelessRequestMeta({ clientCapabilities: { sampling: {} } }).build();
  assert.deepEqual(explicit[McpProtocol.META_CLIENT_CAPABILITIES], { sampling: {} });
  const withHandler = new McpStatelessRequestMeta({
    inputHandler: { resolve: async () => [] },
  }).build();
  assert.deepEqual(withHandler[McpProtocol.META_CLIENT_CAPABILITIES], { elicitation: {} });
  const withoutHandler = new McpStatelessRequestMeta({}).build();
  assert.deepEqual(withoutHandler[McpProtocol.META_CLIENT_CAPABILITIES], {});
});
