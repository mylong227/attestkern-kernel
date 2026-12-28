/**
 * Wave3 / entries：`builtinWasmWorker.ts`（wasm 执行 worker 入口）的可测化判据。
 *
 * 判据口径：**不 spawn 真实 worker 线程**——`node:worker_threads` 用可变的假模块
 * （`parentPort` / `workerData` 走 getter，模块内按使用时读取），入口顶层
 * `await BuiltinWasmWorker.main()` 在 import 时以 `parentPort === null` 走「非 worker
 * 环境静默返回」；随后逐条设置假端口 + 假 `workerData` 调用 `main()`。
 *
 * wasm 模块字节是手写二进制（无外部 fixture）：RUN_VOID / RUN_I32 / IMPORTS / C-ABI
 * 四个模块在用例里先由真实 `WebAssembly.Module` 编译验证，避免「假的 wasm 夹具」。
 * `callWithInput` 用假 exports + 真 `WebAssembly.Memory` 覆盖 ok/trap/越界/超限。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { BuiltinWasmWorker } from '../../../../src/kernel/adapters/isolation/builtinWasmWorker.ts';
import type { BuiltinWasmWorkerData } from '../../../../src/kernel/adapters/isolation/builtinWasmWorker/builtinWasmWorkerData.ts';
import type { BuiltinWasmWorkerMessage } from '../../../../src/kernel/adapters/isolation/builtinWasmWorker/builtinWasmWorkerMessage.ts';

/** 只用到 `postMessage` 的假端口。 */
interface FakePort {
  readonly messages: unknown[];
  postMessage(message: unknown): void;
}

const mockState = vi.hoisted(() => ({
  parentPort: null as FakePort | null,
  workerData: undefined as unknown,
}));

// 模块按「使用时读取」消费这两个绑定：getter 让每个用例能换端口/载荷。
vi.mock('node:worker_threads', () => ({
  get parentPort() {
    return mockState.parentPort;
  },
  get workerData() {
    return mockState.workerData;
  },
}));

/** wasm 线性内存的最小面。 */
interface MemoryLike {
  readonly buffer: ArrayBuffer;
}

/** 测试需要的 `WebAssembly` 最小面（主 tsconfig 无 DOM lib，故就地声明）。 */
interface WasmGlobalFace {
  readonly Memory: new (descriptor: { readonly initial: number }) => MemoryLike;
  instantiate(module: object, imports: object): Promise<{ exports: Record<string, unknown> }>;
  readonly Module: new (bytes: Uint8Array) => object;
}

const wasmGlobal = (globalThis as unknown as { readonly WebAssembly: WasmGlobalFace }).WebAssembly;

/** 手写 wasm 二进制（已用真实 `WebAssembly.Module` 验证；见文件头）。 */
const WASM_BASE64 = {
  /** 只有 8 字节头：无 import、无 export。 */
  EMPTY: 'AGFzbQEAAAA=',
  /** `() -> ()` 导出 `run`。 */
  RUN_VOID: 'AGFzbQEAAAABBAFgAAADAgEABwcBA3J1bgAACgQBAgAL',
  /** `() -> i32` 导出 `run`（返回 7）。 */
  RUN_I32: 'AGFzbQEAAAABBQFgAAF/AwIBAAcHAQNydW4AAAoGAQQAQQcL',
  /** 声明 `env.foo` import：用于「默认拒绝全部 import」。 */
  IMPORTS: 'AGFzbQEAAAABBAFgAAACCwEDZW52A2ZvbwAA',
  /** C-ABI：导出 memory / attestkern_alloc / attestkern_dealloc / process(ptr,len)->i64。 */
  ABI: 'AGFzbQEAAAABEQNgAX8Bf2ACf38BfmACf38AAwQDAAECBQMBAAEHPAQQYXR0ZXN0a2Vybl9hbGxvYwAAB3Byb2Nlc3MAARJhdHRlc3RrZXJuX2RlYWxsb2MAAgZtZW1vcnkCAAoWAwQAIAALDAAgAK0gAa1CIIZ8CwIACw==',
} as const;

const moduleOf = (base64: string): Uint8Array => Buffer.from(base64, 'base64');

/** 先证明夹具本身是合法 wasm：否则下面所有 trap/ok 断言都可能是「假象」。 */
const assertValidWasm = (): void => {
  for (const base64 of Object.values(WASM_BASE64)) {
    assert.doesNotThrow(() => new wasmGlobal.Module(moduleOf(base64)));
  }
};

const fakePort = (): FakePort => {
  const messages: unknown[] = [];
  return {
    messages,
    postMessage: (message: unknown): void => {
      messages.push(message);
    },
  };
};

/** 以给定 `workerData` 跑一次 `main()`，返回端口收到的消息。 */
const runMain = async (workerData: BuiltinWasmWorkerData): Promise<readonly unknown[]> => {
  const port = fakePort();
  mockState.parentPort = port;
  mockState.workerData = workerData;
  try {
    await BuiltinWasmWorker.main();
  } finally {
    mockState.parentPort = null;
  }
  return port.messages;
};

/** 保留真实编译和导入检查，在实例化边界提供可控的 ABI 导出。 */
const runAbi = async (
  exports: Record<string, unknown>,
  data: BuiltinWasmWorkerData,
): Promise<BuiltinWasmWorkerMessage> => {
  const instantiate = vi.spyOn(wasmGlobal, 'instantiate').mockResolvedValueOnce({ exports });
  try {
    const messages = await runMain(data);
    assert.equal(messages.length, 1);
    return messages[0] as BuiltinWasmWorkerMessage;
  } finally {
    instantiate.mockRestore();
  }
};

/** 造一组合法 C-ABI 导出：alloc 返回 0，entry 写 output 到 2048 并回 packed(ptr,len)。 */
interface AbiFixture {
  readonly exports: Record<string, unknown>;
  readonly deallocated: readonly (readonly number[])[];
}

const abiFixture = (
  options: {
    readonly output?: string;
    readonly outPtr?: number;
    readonly packed?: bigint | number;
    readonly omitAlloc?: boolean;
    readonly omitDealloc?: boolean;
    readonly memory?: unknown;
    readonly entry?: unknown;
  } = {},
): AbiFixture => {
  const memory = new wasmGlobal.Memory({ initial: 1 });
  const output = Buffer.from(options.output ?? 'result', 'utf8');
  const outPtr = options.outPtr ?? 2_048;
  const deallocated: number[][] = [];
  const entry = options.entry ?? ((): bigint | number => {
    const target = (options.memory ?? memory) as MemoryLike;
    if (outPtr + output.length <= target.buffer.byteLength) {
      new Uint8Array(target.buffer).set(output, outPtr);
    }
    return options.packed ?? ((BigInt(output.length) << 32n) | BigInt(outPtr));
  });
  const exports: Record<string, unknown> = {
    attestkern_alloc: (): number => 0,
    process: entry,
    memory: options.memory ?? memory,
  };
  if (options.omitAlloc === true) delete exports['attestkern_alloc'];
  if (options.omitDealloc !== true) {
    exports['attestkern_dealloc'] = (ptr: number, len: number): void => {
      deallocated.push([ptr, len]);
    };
  }
  return { exports, deallocated };
};

test('夹具自检：四个手写 wasm 模块都能被真实引擎编译', () => {
  assertValidWasm();
});

test('import 安全：非 worker 环境（parentPort === null）main() 静默返回，不抛', async () => {
  mockState.parentPort = null;
  await assert.doesNotReject(() => BuiltinWasmWorker.main());
});

test('main：声明了 import 的模块一律 imports-denied（含模块名与字段名）', async () => {
  const messages = await runMain({ bytesBase64: WASM_BASE64.IMPORTS });
  assert.deepEqual(messages, [{ kind: 'imports-denied', imports: ['env.foo'] }]);
});

test('main：无 export → entry-missing（未找到函数导出）', async () => {
  const messages = await runMain({ bytesBase64: WASM_BASE64.EMPTY });
  assert.deepEqual(messages, [{ kind: 'entry-missing', entry: '(未找到函数导出)' }]);
});

test('main：指定了不存在的 entry → entry-missing 带回原名', async () => {
  const messages = await runMain({ bytesBase64: WASM_BASE64.RUN_VOID, entry: 'missing' });
  assert.deepEqual(messages, [{ kind: 'entry-missing', entry: 'missing' }]);
});

test('main：自动挑选第一个函数导出，undefined 返回值归一为 null', async () => {
  const messages = await runMain({ bytesBase64: WASM_BASE64.RUN_VOID });
  assert.deepEqual(messages, [{ kind: 'ok', value: null }]);
});

test('main：数值返回值转字符串', async () => {
  const messages = await runMain({ bytesBase64: WASM_BASE64.RUN_I32 });
  assert.deepEqual(messages, [{ kind: 'ok', value: '7' }]);
});

test('main：编译失败 → trap，reason 带错误名与可读原因', async () => {
  const messages = await runMain({ bytesBase64: Buffer.from('not-wasm', 'utf8').toString('base64') });
  assert.equal(messages.length, 1);
  const trap = messages[0] as { kind: string; reason: string };
  assert.equal(trap.kind, 'trap');
  assert.match(trap.reason, /^CompileError: /u);
});

test('main：C-ABI 模式（给了 input）→ 写内存/调入口/读回，返回模块处理结果', async () => {
  const messages = await runMain({ bytesBase64: WASM_BASE64.ABI, input: 'hello' });
  assert.deepEqual(messages, [{ kind: 'ok', value: 'hello' }]);
});

test('main：C-ABI 模式返回长度超 cap → trap（读回之前拒绝）', async () => {
  const messages = await runMain({
    bytesBase64: WASM_BASE64.ABI,
    input: 'hello',
    maxOutputBytes: 2,
  });
  const trap = messages[0] as { kind: string; reason: string };
  assert.equal(trap.kind, 'trap');
  assert.match(trap.reason, /超限（5 > 2 字节）/u);
});

test('main ABI：ok 路径 —— 写 input、读回 output、调用 dealloc', async () => {
  const fixture = abiFixture({ output: 'pong' });
  const message = await runAbi(fixture.exports, { bytesBase64: WASM_BASE64.ABI, input: 'ping' });
  assert.deepEqual(message, { kind: 'ok', value: 'pong' });
  assert.deepEqual(fixture.deallocated, [[2_048, 4]]);
});

test('main ABI：dealloc 可选 —— 缺失时不报错，仍回 ok', async () => {
  const fixture = abiFixture({ output: 'pong', omitDealloc: true });
  const message = await runAbi(fixture.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'ping',
  });
  assert.deepEqual(message, { kind: 'ok', value: 'pong' });
});

test('main ABI：entry 返回 number（非 bigint）也按 i64 位域解析', async () => {
  const fixture = abiFixture({ output: 'word', packed: (4n << 32n) | 2_048n });
  const numericFixture = abiFixture({ output: 'word', packed: 4 * 2 ** 32 + 2_048 });
  const fromNumber = await runAbi(numericFixture.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
  });
  assert.deepEqual(fromNumber, { kind: 'ok', value: 'word' });
  const fromBigint = await runAbi(fixture.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
  });
  assert.deepEqual(fromBigint, { kind: 'ok', value: 'word' });
});

test('main ABI：input 是空串 → 空载荷，返回长度 0 的 ok', async () => {
  const fixture = abiFixture({ output: '' });
  const message = await runAbi(fixture.exports, { bytesBase64: WASM_BASE64.ABI, input: '' });
  assert.deepEqual(message, { kind: 'ok', value: '' });
});

test('main ABI：自定义 entry 名生效', async () => {
  const memory = new wasmGlobal.Memory({ initial: 1 });
  const fixture = abiFixture({ output: 'custom', memory });
  const custom = fixture.exports['process'];
  fixture.exports['run_it'] = custom;
  const message = await runAbi(fixture.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
    entry: 'run_it',
  });
  assert.deepEqual(message, { kind: 'ok', value: 'custom' });
});

test('main ABI：缺 attestkern_alloc / 缺入口 / memory 非 wasm 内存 → trap（fail-closed）', async () => {
  const noAlloc = abiFixture({ omitAlloc: true });
  const noAllocMessage = await runAbi(noAlloc.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
  });
  assert.equal(noAllocMessage.kind, 'trap');

  const noEntryFixture = abiFixture();
  delete noEntryFixture.exports['process'];
  const noEntryMessage = await runAbi(noEntryFixture.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
  });
  assert.equal(noEntryMessage.kind, 'trap');
  assert.match((noEntryMessage as { reason: string }).reason, /实际入口 process=undefined/u);

  const plainMemory = abiFixture({ memory: { buffer: new ArrayBuffer(65_536) } });
  const plainMemoryMessage = await runAbi(plainMemory.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
  });
  assert.equal(plainMemoryMessage.kind, 'trap');
  assert.match((plainMemoryMessage as { reason: string }).reason, /C-ABI 模式要求模块导出/u);
});

test('main ABI：返回长度超 maxOutputBytes → trap，且不读回', async () => {
  const fixture = abiFixture({ output: 'abcdef' });
  const message = await runAbi(fixture.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
    maxOutputBytes: 5,
  });
  assert.equal(message.kind, 'trap');
  assert.match((message as { reason: string }).reason, /超限（6 > 5 字节）/u);
  assert.deepEqual(fixture.deallocated, []);
});

test('main ABI：返回 (ptr,len) 越界 → trap；负数 i64 视作超界', async () => {
  const beyond = abiFixture({ outPtr: 65_536, packed: (2n << 32n) | 65_536n });
  const beyondMessage = await runAbi(beyond.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
  });
  assert.equal(beyondMessage.kind, 'trap');
  assert.match((beyondMessage as { reason: string }).reason, /返回值越界/u);

  const negative = abiFixture({ packed: -1n });
  const negativeMessage = await runAbi(negative.exports, {
    bytesBase64: WASM_BASE64.ABI,
    input: 'x',
  });
  assert.equal(negativeMessage.kind, 'trap');
  assert.match((negativeMessage as { reason: string }).reason, /返回值越界/u);
  assert.deepEqual(negative.deallocated, []);
});

test('main：trap 的原因对「非 Error 抛出」同样可读（String(...) 兜底）', async () => {
  const throwing: BuiltinWasmWorkerData = {
    get bytesBase64(): string {
      throw 'string-fault';
    },
  };
  const messages = await runMain(throwing);
  assert.deepEqual(messages, [{ kind: 'trap', reason: 'string-fault' }]);
});

test('main：环境缺 WebAssembly 全局 → trap（不静默降级；重新 import 以覆盖模块级快照）', async () => {
  const port = fakePort();
  mockState.parentPort = port;
  mockState.workerData = { bytesBase64: WASM_BASE64.EMPTY } satisfies BuiltinWasmWorkerData;
  vi.stubGlobal('WebAssembly', undefined);
  try {
    vi.resetModules();
    await import('../../../../src/kernel/adapters/isolation/builtinWasmWorker.ts');
  } finally {
    vi.unstubAllGlobals();
    mockState.parentPort = null;
  }
  assert.deepEqual(port.messages, [
    { kind: 'trap', reason: '运行环境缺 WebAssembly 全局（wasm 档不可用，不静默降级）' },
  ]);
});

/**
 * 仍不可达：
 * - `private constructor() {}`：纯静态类按设计禁止实例化，构造体永不被调用
 *   （V8 计入函数覆盖，故函数覆盖停在 ~92% 而非 100%）。
 * - wasm `instantiate` 失败分支：走到 instantiate 之前已先按 import 列表拒绝，构造不出
 *   「能编译、无 import、但实例化失败」的合法模块；该分支由 catch 统一覆盖（编译失败同路径）。
 */
