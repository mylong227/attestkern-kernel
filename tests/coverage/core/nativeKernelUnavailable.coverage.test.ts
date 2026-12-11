/**
 * 覆盖率补测（域 D / native）：`NativeKernel` 的**不可用分支**与**桩模块兜底**。
 *
 * 通过 `vi.mock` 替换 `node:fs.existsSync` / `node:module.createRequire`，在不依赖真实
 * 原生件的前提下覆盖：
 *  - `.node` 缺失 ⇒ available()=false + failureReason 指引，全部调用抛 NativeKernelUnavailableError；
 *  - 加载抛错 / 模块未导出 `call` 两种失败原因；
 *  - 加载成功时各响应的**形状兜底**（非字符串 root、非数组 tree/files/conflicts、缺 error 等）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

/** 当前桩模式（模块级开关，构造 NativeKernel 时读取）。 */
const state = vi.hoisted(() => ({
  mode: 'missing' as 'missing' | 'stub' | 'noCall' | 'throw',
  stub: undefined as unknown,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: string) => {
      if (state.mode === 'missing') return false;
      // 桩模式：让插件路径解析固定命中第一候选（不依赖本机是否构建过原生件）。
      return path.endsWith('attestkern_napi.node') ? true : actual.existsSync(path);
    },
  };
});

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();
  return {
    ...actual,
    createRequire: (url: string | URL) => {
      if (state.mode === 'missing') return actual.createRequire(url);
      const requireStub = (): unknown => {
        if (state.mode === 'throw') throw new Error('dlopen failed');
        return state.stub;
      };
      return requireStub;
    },
  };
});

import {
  NativeKernel,
  NativeKernelUnavailableError,
} from '../../../src/kernel/native/nativeKernel.ts';

/** 假 N-API 模块：按方法名返回可编程响应。 */
class StubNativeModule {
  public readonly calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  public readonly handlers = new Map<string, (params?: Record<string, unknown>) => Record<string, unknown>>();

  public call(json: string): string {
    const parsed = JSON.parse(json) as { method: string; params?: Record<string, unknown> };
    this.calls.push(parsed);
    const handler = this.handlers.get(parsed.method);
    if (handler === undefined) throw new Error(`unexpected method: ${parsed.method}`);
    return JSON.stringify(handler(parsed.params));
  }

  public on(method: string, handler: (params?: Record<string, unknown>) => Record<string, unknown>): this {
    this.handlers.set(method, handler);
    return this;
  }
}

test('`.node` 缺失：available=false、给出构建指引、所有调用抛 NativeKernelUnavailableError', () => {
  state.mode = 'missing';
  const kernel = new NativeKernel();
  assert.equal(kernel.available(), false);
  assert.match(kernel.failureReason() ?? '', /未安装/u);
  assert.match(kernel.modulePath(), /attestkern_napi\.node$/u);
  for (const invoke of [
    () => kernel.ping(),
    () => kernel.mergeThreeWay('a', 'b', 'c'),
    () => kernel.scanTree('/ws', '.', 1),
    () => kernel.searchPaths('/ws', 'x'),
    () => kernel.walkFiles('/ws'),
    () => kernel.toolCall('fs.read_file', {}, 'c1'),
    () => kernel.estimateTokens([]),
  ]) {
    assert.throws(invoke, (error: unknown) => error instanceof NativeKernelUnavailableError);
  }
});

test('加载抛错：failureReason 为底层错误文案', () => {
  state.mode = 'throw';
  const kernel = new NativeKernel();
  assert.equal(kernel.available(), false);
  assert.match(kernel.failureReason() ?? '', /dlopen failed/u);
});

test('模块未导出 call：available=false 且原因明确', () => {
  state.mode = 'noCall';
  state.stub = { ping: () => '{}' };
  const kernel = new NativeKernel();
  assert.equal(kernel.available(), false);
  assert.match(kernel.failureReason() ?? '', /未导出 call/u);
});

test('桩模块加载成功：方法分发与全部形状兜底', () => {
  state.mode = 'stub';
  const stub = new StubNativeModule()
    .on('ping', () => ({ ok: true, pong: true, native: true }))
    .on('merge.three_way', () => ({ ok: true }))
    .on('fs.scan_tree', () => ({ ok: true }))
    .on('fs.search_paths', () => ({ ok: true }))
    .on('fs.walk_files', () => ({ ok: true }))
    .on('tool_call', () => ({ ok: false }))
    .on('root.get', () => ({ ok: true, root: 42 }))
    .on('root.set', () => ({ ok: true }))
    .on('tools.list', () => ({ ok: true }))
    .on('session.submit', () => ({ ok: true }))
    .on('session.ops', () => ({ ok: true }))
    .on('context.render', () => ({ ok: true }))
    .on('context.estimate', () => ({ ok: true, tokens: 7 }))
    .on('approval.check', () => ({ ok: true, decision: { decision: 'deny' } }));
  state.stub = stub;

  const kernel = new NativeKernel();
  assert.equal(kernel.available(), true);
  assert.equal(kernel.failureReason(), undefined);
  assert.deepEqual(kernel.ping(), { ok: true, pong: true, native: true });

  // merge：缺 content/reason/conflicts 时全部走兜底。
  assert.deepEqual(kernel.mergeThreeWay('a', 'b', 'c'), { ok: true, conflicts: [] });
  assert.equal(kernel.scanTree('/ws', '.', 1).root, '');
  assert.deepEqual(kernel.scanTree('/ws', '.', 1).tree, []);
  assert.deepEqual(kernel.searchPaths('/ws', 'x').files, []);
  assert.deepEqual(kernel.walkFiles('/ws').files, []);
  assert.equal(kernel.walkFiles('/ws').truncated, false);

  const unknownTool = kernel.toolCall('x', {}, 'c1');
  assert.equal(unknownTool.ok, false);
  assert.equal(unknownTool.output, '');
  assert.equal(unknownTool.wrapped, false);
  assert.equal(unknownTool.rejected, false);
  assert.equal(unknownTool.error, undefined);

  // root.get 非字符串 ⇒ String() 化。
  assert.equal(kernel.getRoot(), '42');
  kernel.setWorkspaceRoot('/next');
  assert.deepEqual(stub.calls.at(-1)?.params, { root: '/next' });

  // tools/ops 非数组时统一收窄为空数组（畸形 .node 响应不得把 undefined 交给调用方）。
  assert.deepEqual(kernel.toolsList(), []);
  assert.deepEqual(kernel.sessionSubmit({ kind: 'x' }), []);
  assert.deepEqual(kernel.sessionOps(), []);
  assert.deepEqual(kernel.contextRender(), { tokens: undefined, context: undefined });
  assert.equal(kernel.estimateTokens([{ content: 'x' }]), 7);
  assert.equal(kernel.approvalCheck('x', {}).decision, 'deny');

  // 带 error 的 ok=false 响应：call 抛错文案取 error 字段。
  stub.on('ping', () => ({ ok: false, error: 'boom' }));
  assert.throws(() => kernel.ping(), /boom/u);
  // error 缺失时的兜底文案。
  stub.on('ping', () => ({ ok: false }));
  assert.throws(() => kernel.ping(), /原生内核调用失败/u);
});
