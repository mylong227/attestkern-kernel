/**
 * 覆盖补测：`adapters/isolation/builtinWasmWorker.ts`（wasm 执行 worker 主体）。
 *
 * `node:worker_threads` 用 getter 桩（`parentPort` / `workerData` 在每次 `resetModules` 后按用例取值），
 * 配合**手写的最小 wasm 模块字节**（无第三方工具链）覆盖 worker 的全部返回协议：
 * - `{kind:'ok'}`（返回值转字符串 / undefined → null）、`{kind:'trap'}`（编译失败 / 越界 / 超限 / 运行时 trap）；
 * - `{kind:'imports-denied'}`（任何 import 默认拒绝）、`{kind:'entry-missing'}`（显式名缺失 / 没有函数导出）；
 * - C-ABI 模式：`attestkern_alloc` → 写内存 → 入口(ptr,len) → 读回 → 可选 `attestkern_dealloc`；
 * - 缺 `WebAssembly` 全局 / 非 worker 环境（port=null）的 fail-closed 行为。
 *
 * 不启动真实 worker 线程、不加载外部 wasm 文件：所有字节都在本文件内。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const workerState = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  port: null as null | { postMessage: (message: unknown) => void },
  messages: [] as unknown[],
}));

vi.mock('node:worker_threads', () => ({
  get parentPort(): null | { postMessage: (message: unknown) => void } {
    return workerState.port;
  },
  get workerData(): Record<string, unknown> {
    return workerState.data;
  },
}));

const WORKER_PATH = '../../../../src/kernel/adapters/isolation/builtinWasmWorker.ts';

/** wasm 字节（手写最小模块，见各常量注释）。 */
const MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const bytes = (body: readonly number[]): Uint8Array => Uint8Array.from([...MAGIC, ...body]);

/** `f() -> i32 42`。 */
const FUNC_42 = bytes([
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00,
  0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b,
]);

/** `f() -> ()`（返回 undefined）。 */
const FUNC_UNIT = bytes([
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00,
  0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b,
]);

/** 声明一个 import（`e.f`）的模块（默认拒绝执行）。 */
const WITH_IMPORT = bytes([
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x02, 0x07, 0x01, 0x01, 0x65, 0x01, 0x66, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x67, 0x00, 0x01,
  0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b,
]);

/** 只导出 memory（没有函数导出）。 */
const MEMORY_ONLY = bytes([
  0x05, 0x03, 0x01, 0x00, 0x01,
  0x07, 0x05, 0x01, 0x01, 0x6d, 0x02, 0x00,
]);

const ABI_TYPES = [
  0x01, 0x11, 0x03,
  0x60, 0x01, 0x7f, 0x01, 0x7f,
  0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7e,
  0x60, 0x02, 0x7f, 0x7f, 0x00,
];
const ABI_FUNCTIONS = [0x03, 0x04, 0x03, 0x00, 0x01, 0x02];
const ABI_MEMORY = [0x05, 0x03, 0x01, 0x00, 0x01];
const EXPORTS_WITH_DEALLOC = [
  0x07, 0x3c, 0x04, 0x10, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x6b, 0x65, 0x72,
  0x6e, 0x5f, 0x61, 0x6c, 0x6c, 0x6f, 0x63, 0x00, 0x00, 0x07, 0x70, 0x72, 0x6f,
  0x63, 0x65, 0x73, 0x73, 0x00, 0x01, 0x12, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74,
  0x6b, 0x65, 0x72, 0x6e, 0x5f, 0x64, 0x65, 0x61, 0x6c, 0x6c, 0x6f, 0x63, 0x00,
  0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
];
const EXPORTS_WITHOUT_DEALLOC = [
  0x07, 0x27, 0x03, 0x10, 0x61, 0x74, 0x74, 0x65, 0x73, 0x74, 0x6b, 0x65, 0x72,
  0x6e, 0x5f, 0x61, 0x6c, 0x6c, 0x6f, 0x63, 0x00, 0x00, 0x07, 0x70, 0x72, 0x6f,
  0x63, 0x65, 0x73, 0x73, 0x00, 0x01, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79,
  0x02, 0x00,
];
const ALLOC_RETURNS_LEN = [0x04, 0x00, 0x20, 0x00, 0x0b];
const ALLOC_RETURNS_ZERO = [0x04, 0x00, 0x41, 0x00, 0x0b];
/** `(ptr,len) -> i64`，返回 `(len << 32) | ptr`。 */
const PROCESS_ECHO = [0x0c, 0x00, 0x20, 0x00, 0xad, 0x20, 0x01, 0xad, 0x42, 0x20, 0x86, 0x7c, 0x0b];
/** 返回 ptr=70000,len=1（超出 64 KiB 线性内存）。 */
const PROCESS_OOB = [0x0c, 0x00, 0x42, 0xf0, 0xa2, 0x04, 0x42, 0x01, 0x42, 0x20, 0x86, 0x7c, 0x0b];
const ABI_DEALLOC = [0x02, 0x00, 0x0b];

const ABI_WITH_DEALLOC = bytes([
  ...ABI_TYPES,
  ...ABI_FUNCTIONS,
  ...ABI_MEMORY,
  ...EXPORTS_WITH_DEALLOC,
  0x0a, 0x16, 0x03,
  ...ALLOC_RETURNS_LEN,
  ...PROCESS_ECHO,
  ...ABI_DEALLOC,
]);

const ABI_WITHOUT_DEALLOC = bytes([
  ...ABI_TYPES,
  ...ABI_FUNCTIONS,
  ...ABI_MEMORY,
  ...EXPORTS_WITHOUT_DEALLOC,
  0x0a, 0x16, 0x03,
  ...ALLOC_RETURNS_LEN,
  ...PROCESS_ECHO,
  ...ABI_DEALLOC,
]);

const ABI_OUT_OF_BOUNDS = bytes([
  ...ABI_TYPES,
  ...ABI_FUNCTIONS,
  ...ABI_MEMORY,
  ...EXPORTS_WITHOUT_DEALLOC,
  0x0a, 0x16, 0x03,
  ...ALLOC_RETURNS_ZERO,
  ...PROCESS_OOB,
  ...ABI_DEALLOC,
]);

const encoded = (module: Uint8Array): string => Buffer.from(module).toString('base64');

interface WorkerMessage {
  readonly kind: string;
  readonly value?: unknown;
  readonly reason?: string;
  readonly imports?: readonly string[];
  readonly entry?: string;
}

/** 以给定 workerData 重新加载 worker 模块，返回它经 parentPort 发出的消息。 */
const load = async (
  data: Record<string, unknown>,
  withPort = true,
): Promise<readonly WorkerMessage[]> => {
  workerState.messages = [];
  workerState.data = data;
  workerState.port = withPort
    ? {
        postMessage: (message: unknown): void => {
          workerState.messages.push(message);
        },
      }
    : null;
  vi.resetModules();
  await import(WORKER_PATH);
  return workerState.messages as readonly WorkerMessage[];
};

test('非 worker 环境（parentPort=null）⇒ 静默返回，不发消息', async () => {
  const messages = await load({ bytesBase64: encoded(FUNC_42) }, false);
  assert.deepEqual(messages, []);
});

test('缺 WebAssembly 全局 ⇒ trap（如实拒绝，不静默降级）', async () => {
  vi.stubGlobal('WebAssembly', undefined);
  try {
    const messages = await load({ bytesBase64: encoded(FUNC_42) });
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.kind, 'trap');
    assert.match(String(messages[0]?.reason), /缺 WebAssembly 全局/);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('编译失败 ⇒ trap（带可读原因）', async () => {
  const messages = await load({ bytesBase64: Buffer.from([0, 1, 2, 3]).toString('base64') });
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.kind, 'trap');
  assert.match(String(messages[0]?.reason), /CompileError/);
});

test('任何 import 默认拒绝 ⇒ imports-denied（不做 instantiate）', async () => {
  const messages = await load({ bytesBase64: encoded(WITH_IMPORT) });
  assert.deepEqual(messages, [{ kind: 'imports-denied', imports: ['e.f'] }]);
});

test('入口：未指定时取第一个函数导出并回传字符串；返回 undefined 记 null', async () => {
  const ok = await load({ bytesBase64: encoded(FUNC_42) });
  assert.deepEqual(ok, [{ kind: 'ok', value: '42' }]);

  const unit = await load({ bytesBase64: encoded(FUNC_UNIT) });
  assert.deepEqual(unit, [{ kind: 'ok', value: null }]);
});

test('入口缺失：显式名不存在 / 模块没有函数导出 ⇒ entry-missing', async () => {
  const explicit = await load({ bytesBase64: encoded(FUNC_42), entry: 'nope' });
  assert.deepEqual(explicit, [{ kind: 'entry-missing', entry: 'nope' }]);

  const auto = await load({ bytesBase64: encoded(MEMORY_ONLY) });
  assert.deepEqual(auto, [{ kind: 'entry-missing', entry: '(未找到函数导出)' }]);
});

test('运行时 trap（unreachable）⇒ trap 消息', async () => {
  const messages = await load({ bytesBase64: encoded(WITH_IMPORT) });
  assert.equal(messages[0]?.kind, 'imports-denied');
  // 用无 import 的 trap 模块（`f` 内 `unreachable`）。
  const trapModule = bytes([
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x05, 0x01, 0x01, 0x66, 0x00, 0x00,
    0x0a, 0x05, 0x01, 0x03, 0x00, 0x00, 0x0b,
  ]);
  const trapped = await load({ bytesBase64: encoded(trapModule) });
  assert.equal(trapped[0]?.kind, 'trap');
  assert.match(String(trapped[0]?.reason), /unreachable/);
});

test('C-ABI：alloc → 写内存 → process(ptr,len) → 读回 → dealloc（entry 缺省 process）', async () => {
  const messages = await load({ bytesBase64: encoded(ABI_WITH_DEALLOC), input: '12345' });
  assert.deepEqual(messages, [{ kind: 'ok', value: '12345' }]);
});

test('C-ABI：显式 entry 且返回非 bigint（attestkern_alloc）⇒ BigInt 归一、零长度输出', async () => {
  const messages = await load({
    bytesBase64: encoded(ABI_WITH_DEALLOC),
    input: 'abc',
    entry: 'attestkern_alloc',
  });
  assert.deepEqual(messages, [{ kind: 'ok', value: '' }]);
});

test('C-ABI：没有 attestkern_dealloc 也能跑（可选释放）', async () => {
  const messages = await load({ bytesBase64: encoded(ABI_WITHOUT_DEALLOC), input: 'abcd' });
  assert.deepEqual(messages, [{ kind: 'ok', value: 'abcd' }]);
});

test('C-ABI：maxOutputBytes 超限 ⇒ 在读回之前 trap', async () => {
  const messages = await load({
    bytesBase64: encoded(ABI_WITH_DEALLOC),
    input: '12345',
    maxOutputBytes: 2,
  });
  assert.equal(messages[0]?.kind, 'trap');
  assert.match(String(messages[0]?.reason), /返回值超限（5 > 2 字节）/);
});

test('C-ABI：返回越界（ptr+len > memory.byteLength）⇒ trap', async () => {
  const messages = await load({ bytesBase64: encoded(ABI_OUT_OF_BOUNDS), input: 'abcd' });
  assert.equal(messages[0]?.kind, 'trap');
  assert.match(String(messages[0]?.reason), /返回值越界（ptr 70000 \+ len 1/);
});

test('C-ABI：模块缺 attestkern_alloc / memory ⇒ trap 说明 ABI 要求', async () => {
  const messages = await load({ bytesBase64: encoded(FUNC_42), input: 'x' });
  assert.equal(messages[0]?.kind, 'trap');
  assert.match(String(messages[0]?.reason), /C-ABI 模式要求模块导出 attestkern_alloc/);
  assert.match(String(messages[0]?.reason), /实际入口 process=undefined/);
});
