/**
 * 覆盖率补测（域 D / native）：`NativeBackend`。
 *
 * `tryCreate` 的装配（不可用 / ping 失败 / 就绪）、工具别名桥、禁区表、
 * workspace 根对账（含旧内核无 root.* 的永久降级与对齐失败抛错）、
 * 工具执行的三态映射（成功 / 业务拒绝 / 内部失败）、写前账本预检与写后补记。
 *
 * 原生件用桩模块替换（`vi.mock` 加载缝），账本用真实 `FileContentLedger` + 临时目录。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import type { FileContentLedger } from '../../../src/kernel/adapters/tool/fs/fileContentLedger.ts';

/** 桩模式（构造 NativeKernel 时读取）。 */
const state = vi.hoisted(() => ({
  mode: 'stub' as 'missing' | 'stub',
  stub: undefined as unknown,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: string) => {
      if (state.mode === 'missing') return false;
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
      return (): unknown => state.stub;
    },
  };
});

import { FileContentLedger as RealFileContentLedger } from '../../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import { NativeBackend } from '../../../src/kernel/native/nativeBackend.ts';
import type { ToolCall } from '../../../src/contracts/ports/tool/tool/toolCall.ts';

/** 假 N-API 模块。 */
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

  /** 建一个「ping 成功 + root 可对账 + tool_call 可编程」的模块。 */
  public static ready(root: string): StubNativeModule {
    let currentRoot = root;
    return new StubNativeModule()
      .on('ping', () => ({ ok: true, pong: true, native: true }))
      .on('root.get', () => ({ ok: true, root: currentRoot }))
      .on('root.set', (params) => {
        currentRoot = String(params?.['root'] ?? currentRoot);
        return { ok: true };
      })
      .on('context.estimate', () => ({ ok: true, tokens: 11 }))
      .on('context.render', () => ({ ok: true, tokens: 3, context: 'ctx' }))
      // 与真实内核同形：审批结果嵌在 decision 字段里。
      .on('approval.check', () => ({ ok: true, decision: { decision: 'allow' } }))
      .on('tool_call', () => ({ ok: true, output: 'done', wrapped: false, rejected: false, ops: [] }));
  }
}

/** 造一条工具调用。 */
const callOf = (name: string, args: Record<string, unknown>, id = 'call-1'): ToolCall =>
  ({ id, name, arguments: args }) as unknown as ToolCall;

/** 每个用例一个临时工作区（best-effort 清理，Windows 句柄占用不阻断）。 */
const withRoot = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  try {
    await run(root);
  } finally {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // 原生侧句柄占用时忽略。
    }
  }
};

test('内核不可用 / ping 失败：tryCreate 静默回退 undefined', () => {
  state.mode = 'missing';
  assert.equal(NativeBackend.tryCreate(), undefined);

  state.mode = 'stub';
  const brokenPing = new StubNativeModule().on('ping', () => ({ ok: false, error: 'no pong' }));
  state.stub = brokenPing;
  assert.equal(NativeBackend.tryCreate(), undefined);
});

test('就绪装配：别名桥/禁区表与四项 FFI 委托', async () => {
  await withRoot(async (root) => {
    const stub = StubNativeModule.ready(root);
    state.mode = 'stub';
    state.stub = stub;
    const backend = NativeBackend.tryCreate();
    assert.ok(backend !== undefined);
    // 别名桥放行 fs 三工具；禁区与未入表工具不放行。
    assert.equal(backend.supports('read_file'), true);
    assert.equal(backend.supports('list_dir'), true);
    assert.equal(backend.supports('write_file'), true);
    assert.equal(backend.supports('shell'), false);
    assert.equal(backend.supports('rollback'), false);
    assert.equal(backend.supports('glob'), false);

    assert.equal(backend.estimateTokens([{ content: 'x' }]), 11);
    assert.deepEqual(backend.contextRender(), { tokens: 3, context: 'ctx' });
    assert.equal(backend.approvalCheck('read_file', {}).decision, 'allow');
  });
});

test('workspace 根对账：不一致纠偏、一致跳过、旧内核永久降级、对齐失败抛错', async () => {
  await withRoot(async (root) => {
    state.mode = 'stub';
    const stub = StubNativeModule.ready('C:/other');
    state.stub = stub;
    const backend = NativeBackend.tryCreate();
    assert.ok(backend !== undefined);

    backend.syncWorkspaceRoot(root);
    assert.deepEqual(stub.calls.at(-1), { method: 'root.set', params: { root } });

    // 已对齐 ⇒ 不再 root.set。
    const setCalls = stub.calls.filter((call) => call.method === 'root.set').length;
    backend.syncWorkspaceRoot(root);
    assert.equal(stub.calls.filter((call) => call.method === 'root.set').length, setCalls);

    // 旧内核无 root.* ⇒ 永久降级，后续不再探测。
    const legacy = new StubNativeModule()
      .on('ping', () => ({ ok: true, pong: true }))
      .on('root.get', () => {
        throw new Error('unknown method: root.get');
      });
    state.stub = legacy;
    const legacyBackend = NativeBackend.tryCreate();
    assert.ok(legacyBackend !== undefined);
    legacyBackend.syncWorkspaceRoot(root);
    assert.equal(legacy.calls.filter((call) => call.method === 'root.get').length, 1);
    legacyBackend.syncWorkspaceRoot(root);
    assert.equal(legacy.calls.filter((call) => call.method === 'root.get').length, 1);

    // 根对齐失败（非 unknown method）必须抛错，让调用方回退 JS。
    const denied = new StubNativeModule()
      .on('ping', () => ({ ok: true, pong: true }))
      .on('root.get', () => {
        throw new Error('permission denied by policy');
      });
    state.stub = denied;
    const deniedBackend = NativeBackend.tryCreate();
    assert.ok(deniedBackend !== undefined);
    assert.throws(() => deniedBackend.syncWorkspaceRoot(root), /工作区根对齐失败/u);
  });
});

test('runTool：别名透传、成功映射、业务拒绝与内部失败三态', async () => {
  await withRoot(async (root) => {
    state.mode = 'stub';
    const stub = StubNativeModule.ready(root);
    stub.on('tool_call', (params) => {
      if (params?.['name'] === 'fs.list_dir') {
        return { ok: false, output: '', wrapped: false, rejected: true, error: '目录不存在', ops: [] };
      }
      if (params?.['name'] === 'fs.read_file') {
        return { ok: false, output: 'partial', wrapped: false, rejected: true, error: 'read denied', ops: [] };
      }
      if (params?.['name'] === 'fs.write_file') {
        return { ok: false, output: 'boom', wrapped: false, rejected: false, ops: [] };
      }
      return { ok: true, output: 'done', wrapped: false, rejected: false, ops: [] };
    });
    state.stub = stub;
    const backend = NativeBackend.tryCreate();
    assert.ok(backend !== undefined);

    const ok = backend.runTool(callOf('shell', { command: 'ls' }));
    assert.equal(ok.ok, true);
    assert.equal(ok.output, 'done');
    assert.equal(ok.error, undefined);
    const forwarded = stub.calls.filter((call) => call.method === 'tool_call').at(-1);
    assert.equal(forwarded?.params?.['name'], 'shell');

    // 被拒且有部分输出：error 取 error 字段，output 保留部分输出。
    const rejectedWithOutput = backend.runTool(callOf('read_file', { path: 'a.txt' }));
    assert.equal(rejectedWithOutput.ok, false);
    assert.equal(rejectedWithOutput.output, 'partial');
    assert.equal(rejectedWithOutput.error, 'read denied');

    // 被拒且输出为空：output 保持 undefined。
    const rejectedEmpty = backend.runTool(callOf('list_dir', { path: 'nope' }));
    assert.equal(rejectedEmpty.ok, false);
    assert.equal(rejectedEmpty.output, undefined);
    assert.equal(rejectedEmpty.error, '目录不存在');

    // 内部失败（未 rejected）⇒ 抛错交给调用方回退 JS。
    assert.throws(() => backend.runTool(callOf('write_file', { path: 'x.txt', content: 'x' })), /原生内核执行失败/u);
  });
});

test('writeStaleGuard：账本基线冲突拒绝，其余情形放行', async () => {
  await withRoot(async (root) => {
    state.mode = 'stub';
    const stub = StubNativeModule.ready(root);
    state.stub = stub;
    const ledger = new RealFileContentLedger();
    const backend = NativeBackend.tryCreate(() => ledger);
    assert.ok(backend !== undefined);

    const absolute = join(root, 'a.txt');
    writeFileSync(absolute, 'disk-content', 'utf8');
    ledger.remember(absolute, 'baseline-content', 'owner-1');

    // 磁盘已被外部改动（与账本基线不符）⇒ 拒绝写入。
    const denied = backend.runTool(callOf('write_file', { path: 'a.txt', content: 'new-content' }, 'w1'), 'owner-1');
    assert.equal(denied.ok, false);
    assert.match(denied.error ?? '', /已被本工具链之外改动/u);

    // 内容与磁盘现状逐字节相同 ⇒ 放行（TS 侧「无变化」口径）。
    const unchanged = backend.runTool(callOf('write_file', { path: 'a.txt', content: 'disk-content' }, 'w2'), 'owner-1');
    assert.equal(unchanged.ok, true);

    // 无基线（新文件/未读过）⇒ 放行。
    const newFile = backend.runTool(callOf('write_file', { path: 'b.txt', content: 'x' }, 'w3'), 'owner-1');
    assert.equal(newFile.ok, true);

    // 空相对路径 ⇒ 放行。
    assert.equal(backend.runTool(callOf('write_file', { path: '', content: 'x' }, 'w4'), 'owner-1').ok, true);

    // 账本基线已追上磁盘 ⇒ 放行。
    ledger.remember(absolute, 'disk-content', 'owner-2');
    assert.equal(
      backend.runTool(callOf('write_file', { path: 'a.txt', content: 'changed' }, 'w5'), 'owner-2').ok,
      true,
    );

    // 目标路径是目录（readFileSync 抛错）⇒ 预检跳过、放行。
    mkdirSync(join(root, 'dir.txt'));
    assert.equal(
      backend.runTool(callOf('write_file', { path: 'dir.txt', content: 'x' }, 'w6'), 'owner-1').ok,
      true,
    );

    // 超过 8 MiB 的既有文件 ⇒ 预检跳过（写路径自己 fail-closed）。
    writeFileSync(join(root, 'huge.bin'), Buffer.alloc(8 * 1024 * 1024 + 1, 0));
    assert.equal(
      backend.runTool(callOf('write_file', { path: 'huge.bin', content: 'x' }, 'w7'), 'owner-1').ok,
      true,
    );

    // 第二个 getRoot 抛错 ⇒ 预检降级放行（只跳过冲突保护，不阻断执行）。
    let rootCalls = 0;
    stub.on('root.get', () => {
      rootCalls += 1;
      // 第 2 次 = 预检内部对账；第 3 次 = 写后补记，正常返回。
      if (rootCalls === 2) throw new Error('root vanished');
      return { ok: true, root };
    });
    assert.equal(
      backend.runTool(callOf('write_file', { path: 'a.txt', content: 'other' }, 'w8'), 'owner-9').ok,
      true,
    );

    // 未注入账本 ⇒ 写前预检整体跳过。
    const noLedger = NativeBackend.tryCreate();
    assert.ok(noLedger !== undefined);
    assert.equal(noLedger.runTool(callOf('write_file', { path: 'a.txt', content: 'y' }, 'w9'), 'owner-1').ok, true);
  });
});

test('recordLedger：写后 remember、读后 observe、异常吞掉不阻断', async () => {
  await withRoot(async (root) => {
    state.mode = 'stub';
    const stub = StubNativeModule.ready(root);
    state.stub = stub;
    const ledger = new RealFileContentLedger();
    const backend = NativeBackend.tryCreate(() => ledger);
    assert.ok(backend !== undefined);

    const writeAbs = join(root, 'written.txt');
    backend.runTool(callOf('write_file', { path: 'written.txt', content: 'written' }, 'l1'), 'owner-w');
    assert.equal(typeof ledger.baselineOf(writeAbs, 'owner-w'), 'string');

    const readAbs = join(root, 'a.txt');
    writeFileSync(readAbs, 'read-content', 'utf8');
    backend.runTool(callOf('read_file', { path: 'a.txt' }, 'l2'), 'owner-r');
    assert.equal(typeof ledger.baselineOf(readAbs, 'owner-r'), 'string');

    // 无 owner / 空路径 ⇒ 不记账（也不报错）。
    backend.runTool(callOf('write_file', { path: 'written.txt', content: 'again' }, 'l3'));
    backend.runTool(callOf('write_file', { path: '', content: 'x' }, 'l4'), 'owner-w');

    // 记账抛错只告警，不阻断工具结果。
    const throwingLedger = {
      remember: () => {
        throw new Error('ledger frozen');
      },
      observe: () => {
        throw new Error('ledger frozen');
      },
      changedSince: () => false,
    } as unknown as FileContentLedger;
    const fragile = NativeBackend.tryCreate(() => throwingLedger);
    assert.ok(fragile !== undefined);
    assert.equal(fragile.runTool(callOf('write_file', { path: 'x.txt', content: 'x' }, 'l5'), 'owner-x').ok, true);

    // 补记阶段内核根读取抛错 ⇒ 记账跳过（工具结果仍如实返回）。
    // 调用序：预检 ledgerFor(#1) → 预检对账(#2) → 补记 ledgerFor(#3) → 补记对账(#4，抛错被 catch)。
    let rootCalls = 0;
    stub.on('root.get', () => {
      rootCalls += 1;
      if (rootCalls >= 4) throw new Error('root gone');
      return { ok: true, root };
    });
    assert.equal(
      backend.runTool(callOf('write_file', { path: 'ghost.txt', content: 'x' }, 'l6'), 'owner-g').ok,
      true,
    );
  });
});
