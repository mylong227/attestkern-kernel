/**
 * Wave2 / plugin：`PluginServiceContainer` 的工具端口降级视图。
 *
 * 判据口径：内层容器用 Map 桩；覆盖字符串键/令牌键两条委托路径、`port.tools` 懒建缓存、
 * 以及注册-只读视图对可选能力（unregister/listDirect/register/markDeferred）的按需透传。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { ContainerPort } from '../../../../src/contracts/ports/runtime/containerPort.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { ServiceKeys } from '../../../../src/contracts/ports/composition/serviceKeys.ts';
import { PluginServiceContainer } from '../../../../src/kernel/plugin/pluginServiceContainer.ts';

interface ToolRegistrarPort extends ToolPort {
  unregister?: (name: string) => boolean;
  listDirect?: () => readonly ToolDefinition[];
  register?: (definition: ToolDefinition, handler: unknown) => void;
  markDeferred?: (names: readonly string[]) => void;
}

class InnerContainer implements ContainerPort {
  public readonly values = new Map<string, unknown>();
  public readonly registrations: string[] = [];
  public readonly overwrites: string[] = [];
  public readonly gets: string[] = [];

  public register(key: string | { readonly name: string }, instance: unknown): void {
    const name = typeof key === 'string' ? key : key.name;
    this.registrations.push(name);
    this.values.set(name, instance);
  }

  public overwrite(key: string | { readonly name: string }, instance: unknown): void {
    const name = typeof key === 'string' ? key : key.name;
    this.overwrites.push(name);
    this.values.set(name, instance);
  }

  public has(key: string | { readonly name: string }): boolean {
    const name = typeof key === 'string' ? key : key.name;
    return this.values.has(name);
  }

  public get<T>(key: string | { readonly name: string }): T {
    const name = typeof key === 'string' ? key : key.name;
    this.gets.push(name);
    return this.values.get(name) as T;
  }
}

const toolsOf = (): ToolRegistrarPort =>
  ({
    name: 'tools',
    list: () => [],
    execute: vi.fn(async () => ({ callId: 'c', ok: true })),
  }) as unknown as ToolRegistrarPort;

test('register/overwrite：字符串键与令牌键都委托内层容器', () => {
  const inner = new InnerContainer();
  const container = new PluginServiceContainer(inner, ServiceKeys);
  const token = { name: 'port.token' } as const;
  container.register('a', 1);
  container.register(token, 2);
  container.overwrite('a', 3);
  container.overwrite(token, 4);
  assert.deepEqual(inner.registrations, ['a', 'port.token']);
  assert.deepEqual(inner.overwrites, ['a', 'port.token']);
  assert.equal(container.has('a'), true);
  assert.equal(container.has(token), true);
  assert.equal(container.get<number>('a'), 3);
  assert.equal(container.get<number>(token), 4);
  assert.deepEqual(inner.gets, ['a', 'port.token']);
});

test('get(port.tools)：返回降级视图且懒建缓存（内层只取一次）', async () => {
  const inner = new InnerContainer();
  const real = toolsOf();
  inner.values.set('port.tools', real);
  const container = new PluginServiceContainer(inner, ServiceKeys);
  const first = container.get<ToolPort>('port.tools');
  const second = container.get<ToolPort>({ name: 'port.tools' });
  assert.equal(first, second);
  assert.equal(inner.gets.length, 1);
  assert.deepEqual(first.list(), []);
  await assert.rejects(() => first.execute({ id: 'c' } as never, {} as never), /插件不得直接执行工具/u);
});

test('降级视图完整透传注册器能力（unregister/listDirect/register/markDeferred）', () => {
  const inner = new InnerContainer();
  const unregister = vi.fn(() => true);
  const listDirect = vi.fn(() => [{ name: 'x' }] as unknown as readonly ToolDefinition[]);
  const register = vi.fn();
  const markDeferred = vi.fn();
  const real = {
    name: 'tools',
    list: () => [{ name: 'x' }],
    execute: async () => ({ callId: 'c', ok: true }),
    unregister,
    listDirect,
    register,
    markDeferred,
  };
  inner.values.set('port.tools', real);
  const view = new PluginServiceContainer(inner, ServiceKeys).get<ToolRegistrarPort>('port.tools');
  assert.equal(view.unregister?.('x'), true);
  assert.deepEqual(view.listDirect?.(), [{ name: 'x' }]);
  view.register?.({ name: 'y', description: 'd', parameters: { type: 'object', properties: {} } }, vi.fn());
  view.markDeferred?.(['y']);
  assert.equal(unregister.mock.calls.length, 1);
  assert.equal(listDirect.mock.calls.length, 1);
  assert.equal(register.mock.calls.length, 1);
  assert.equal(markDeferred.mock.calls.length, 1);
});

test('降级视图：底层可选方法返回 undefined 时回落到安全缺省', () => {
  const inner = new InnerContainer();
  inner.values.set('port.tools', {
    name: 'tools',
    list: () => [{ name: 'fallback' }],
    execute: async () => ({ callId: 'c', ok: true }),
    unregister: () => undefined,
    listDirect: () => undefined,
  });
  const view = new PluginServiceContainer(inner, ServiceKeys).get<ToolRegistrarPort>('port.tools');
  assert.equal(view.unregister?.('x'), false);
  assert.deepEqual(view.listDirect?.(), [{ name: 'fallback' }]);
});

test('降级视图：底层缺可选能力时不暴露对应方法（不留半实现 shim）', () => {
  const inner = new InnerContainer();
  const real = toolsOf();
  inner.values.set('port.tools', real);
  const view = new PluginServiceContainer(inner, ServiceKeys).get<ToolRegistrarPort>('port.tools');
  assert.equal(view.unregister, undefined);
  assert.equal(view.listDirect, undefined);
  assert.equal(view.register, undefined);
  assert.equal(view.markDeferred, undefined);
  assert.deepEqual(view.list(), []);
});
