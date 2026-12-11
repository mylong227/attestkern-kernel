/**
 * 分域覆盖率收口 · native：`NativeBackend` 残差分支（原生件用桩模块替换）。
 *
 * 覆盖：ping 抛非 Error、账本解析器抛错 / 返回 undefined、参数缺 path/content、
 * 失败调用不补记、read_file 目标已被删除、账本 observed/remembered 分支组合。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import type { FileContentLedger } from '../../../../src/kernel/adapters/tool/fs/fileContentLedger.ts';

const state = vi.hoisted(() => ({
  stub: undefined as unknown,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: string) => {
      return path.endsWith('attestkern_napi.node') ? true : actual.existsSync(path);
    },
  };
});

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();
  return {
    ...actual,
    createRequire: () => (): unknown => state.stub,
  };
});

import { NativeBackend } from '../../../../src/kernel/native/nativeBackend.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';

/** 可编程 N-API 桩。 */
class StubNativeModule {
  public readonly handlers =
    new Map<string, (params?: Record<string, unknown>) => Record<string, unknown>>();

  public call(json: string): string {
    const parsed = JSON.parse(json) as { method: string; params?: Record<string, unknown> };
    const handler = this.handlers.get(parsed.method);
    if (handler === undefined) throw new Error(`unexpected method: ${parsed.method}`);
    return JSON.stringify(handler(parsed.params));
  }

  public on(method: string, handler: (params?: Record<string, unknown>) => Record<string, unknown>): this {
    this.handlers.set(method, handler);
    return this;
  }

  public static ready(root: string): StubNativeModule {
    return new StubNativeModule()
      .on('ping', () => ({ ok: true, pong: true, native: true }))
      .on('root.get', () => ({ ok: true, root }))
      .on('root.set', () => ({ ok: true }))
      .on('tool_call', () => ({ ok: true, output: 'done', wrapped: false, rejected: false, ops: [] }));
  }
}

const callOf = (name: string, args: Record<string, unknown>, id = 'c'): ToolCall =>
  ({ id, name, arguments: args }) as unknown as ToolCall;

const withRoot = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-final-d-native-'));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** 记录调用的账本桩。 */
class LedgerSpy {
  public readonly observed: string[] = [];
  public readonly remembered: string[] = [];
  public changed = false;

  public changedSince(): boolean {
    return this.changed;
  }

  public remember(path: string): void {
    this.remembered.push(path);
  }

  public observe(path: string): void {
    this.observed.push(path);
  }
}

test('tryCreate：ping 抛非 Error ⇒ 静默回退（String 化告警）', () => {
  state.stub = {
    call: (): string => {
      throw 'ping-string-failure';
    },
  };
  assert.equal(NativeBackend.tryCreate(), undefined);
});

test('writeStaleGuard：账本解析器抛错 / 返回 undefined 都放行', async () => {
  await withRoot(async (root) => {
    // 工具调用被拒 ⇒ 不进入 recordLedger（否则第二次 ledgerFor 调用会再次抛错）。
    state.stub = StubNativeModule.ready(root).on('tool_call', () => ({
      ok: false,
      output: '',
      wrapped: false,
      rejected: true,
      error: 'denied',
      ops: [],
    }));
    const throwingResolver = NativeBackend.tryCreate(() => {
      throw new Error('ledgerFor boom');
    });
    assert.ok(throwingResolver !== undefined);
    assert.equal(
      throwingResolver.runTool(callOf('write_file', { path: 'a.txt', content: 'x' }, 'w1'), 'owner-1').ok,
      false,
    );

    state.stub = StubNativeModule.ready(root);
    const undefinedResolver = NativeBackend.tryCreate(() => undefined);
    assert.ok(undefinedResolver !== undefined);
    assert.equal(
      undefinedResolver.runTool(callOf('write_file', { path: 'a.txt', content: 'x' }, 'w2'), 'owner-1').ok,
      true,
    );
  });
});

test('writeStaleGuard：缺 content 时按空串比较（nullish 分支）', async () => {
  await withRoot(async (root) => {
    state.stub = StubNativeModule.ready(root);
    const ledger = new LedgerSpy();
    const backend = NativeBackend.tryCreate(() => ledger as unknown as FileContentLedger);
    assert.ok(backend !== undefined);
    writeFileSync(join(root, 'a.txt'), '', 'utf8');
    assert.equal(
      backend.runTool(callOf('write_file', { path: 'a.txt' }, 'w1'), 'owner-1').ok,
      true,
    );

    // 参数缺 path（`?? ''` 的 nullish 分支）⇒ 预检与补记都早退放行。
    assert.equal(
      backend.runTool(callOf('write_file', { content: 'x' }, 'w2'), 'owner-1').ok,
      true,
    );
  });
});

test('recordLedger：失败调用 / 缺 path / read_file 目标已删都不补记', async () => {
  await withRoot(async (root) => {
    const stub = StubNativeModule.ready(root).on('tool_call', (params) => {
      const name = String(params?.['name'] ?? '');
      if (name === 'fs.write_file') {
        return { ok: false, output: '', wrapped: false, rejected: true, error: 'denied', ops: [] };
      }
      return { ok: true, output: 'done', wrapped: false, rejected: false, ops: [] };
    });
    state.stub = stub;
    const ledger = new LedgerSpy();
    const backend = NativeBackend.tryCreate(() => ledger as unknown as FileContentLedger);
    assert.ok(backend !== undefined);

    // 失败调用 ⇒ recordLedger 首条件命中（ok=false）。
    backend.runTool(callOf('write_file', { path: 'a.txt', content: 'x' }, 'f1'), 'owner-1');

    // 成功调用但缺 path ⇒ `relative === ''` 早退。
    backend.runTool(callOf('read_file', {}, 'f2'), 'owner-1');

    // 成功 read_file 但目标不存在 ⇒ observe 不执行。
    backend.runTool(callOf('read_file', { path: 'missing.txt' }, 'f3'), 'owner-1');
    assert.deepEqual(ledger.observed, []);
    assert.deepEqual(ledger.remembered, []);
  });
});

test('runTool：失败但无 error 字段 ⇒ error 回落到 output', async () => {
  await withRoot(async (root) => {
    state.stub = StubNativeModule.ready(root).on('tool_call', () => ({
      ok: false,
      output: 'partial-output',
      wrapped: false,
      rejected: true,
      ops: [],
    }));
    const backend = NativeBackend.tryCreate();
    assert.ok(backend !== undefined);
    const result = backend.runTool(callOf('read_file', { path: 'a.txt' }, 'r1'));
    assert.equal(result.ok, false);
    assert.equal(result.error, 'partial-output');
  });
});
