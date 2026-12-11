/**
 * 覆盖补测：`registryToolPort.ts`（工具聚合适配器）。
 *
 * 纯内存桩工具：覆盖注册/重名/反注册/延迟加载过滤/执行校验（必填 + 类型）/未知工具/
 * 处理器异常兜底与 callId 权威覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RegistryToolPort } from '../../../../src/kernel/adapters/tool/registryToolPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';

const context: ToolContext = { sessionId: 'sess', workspaceRoot: process.cwd() };
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: 'call-1', name, arguments: args });

const definitionOf = (name: string, extra: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: `${name} 描述`,
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string' },
      count: { type: 'number' },
      list: { type: 'array' },
      flag: { type: 'boolean' },
    },
    required: ['text'],
  },
  ...extra,
});

const okHandler = (output = 'ok') => (): Promise<ToolResult> =>
  Promise.resolve({ callId: 'ignored', ok: true, output });

test('register / list / unregister：按注册顺序；重名抛错；反注册返回是否存在', () => {
  const registry = new RegistryToolPort();
  assert.equal(registry.name, 'registry');
  registry.register(definitionOf('a'), okHandler());
  registry.register(definitionOf('b'), okHandler());
  assert.deepEqual(registry.list().map((definition) => definition.name), ['a', 'b']);
  assert.throws(() => registry.register(definitionOf('a'), okHandler()), /工具重复注册: a/);
  assert.equal(registry.unregister('a'), true);
  assert.equal(registry.unregister('a'), false);
  assert.deepEqual(registry.list().map((definition) => definition.name), ['b']);
});

test('deferred：listDirect 过滤延迟工具；markDeferred 忽略未知名', () => {
  const registry = new RegistryToolPort();
  registry.register(definitionOf('direct'), okHandler());
  registry.register(definitionOf('lazy'), okHandler());
  registry.markDeferred(['lazy', 'unknown']);
  assert.deepEqual(registry.list().map((definition) => definition.name), ['direct', 'lazy']);
  assert.deepEqual(registry.listDirect().map((definition) => definition.name), ['direct']);
});

test('execute：未知工具 ⇒ ok:false（不抛异常）', async () => {
  const registry = new RegistryToolPort();
  const result = await registry.execute(call('nope', {}), context);
  assert.deepEqual(result, { callId: 'call-1', ok: false, error: '未知工具: nope' });
});

test('execute：缺少必填参数 ⇒ 明确报错', async () => {
  const registry = new RegistryToolPort();
  registry.register(definitionOf('t'), okHandler());
  const result = await registry.execute(call('t', {}), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, '缺少必填参数: text');
});

test('execute：类型校验（string/number/boolean/array/null 特殊形态）', async () => {
  const registry = new RegistryToolPort();
  registry.register(definitionOf('t'), okHandler());
  const cases: readonly (readonly [Record<string, unknown>, string])[] = [
    [{ text: 1 }, '参数 text 类型不符: 期望 string, 实际 number'],
    [{ text: 'x', count: 'many' }, '参数 count 类型不符: 期望 number, 实际 string'],
    [{ text: 'x', flag: 1 }, '参数 flag 类型不符: 期望 boolean, 实际 number'],
    [{ text: 'x', list: {} }, '参数 list 类型不符: 期望 array, 实际 object'],
    [{ text: 'x', list: null }, '参数 list 类型不符: 期望 array, 实际 null'],
    [{ text: 'x', count: [] }, '参数 count 类型不符: 期望 number, 实际 array'],
  ];
  for (const [args, error] of cases) {
    const result = await registry.execute(call('t', args), context);
    assert.equal(result.ok, false, JSON.stringify(args));
    assert.equal(result.error, error);
  }
});

test('execute：Schema 无 type 的属性跳过校验；未知实参键不校验', async () => {
  const registry = new RegistryToolPort();
  registry.register(
    {
      name: 'loose',
      description: 'loose',
      parameters: {
        type: 'object',
        properties: { anything: {}, typed: 'no-type', wrongType: { type: 42 } },
      },
    },
    okHandler('loose-ok'),
  );
  const result = await registry.execute(
    call('loose', { anything: { deep: true }, typed: 42, wrongType: 'x', extra: [] }),
    context,
  );
  assert.equal(result.ok, true);
  assert.equal(result.output, 'loose-ok');
});

test('execute：成功时以权威 call.id 覆盖工具自报 callId', async () => {
  const registry = new RegistryToolPort();
  registry.register(definitionOf('t'), okHandler('done'));
  const result = await registry.execute(call('t', { text: 'x' }), context);
  assert.deepEqual(result, { callId: 'call-1', ok: true, output: 'done' });
});

test('execute：处理器抛错 ⇒ 失败结果（错误文案归一），不冒泡', async () => {
  const registry = new RegistryToolPort();
  registry.register(definitionOf('t'), () => Promise.reject(new Error('handler exploded')));
  const result = await registry.execute(call('t', { text: 'x' }), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'handler exploded');
});
