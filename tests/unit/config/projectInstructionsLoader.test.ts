/**
 * ProjectInstructionsLoader 契约测试（阶段2 步骤2）：实例级缓存 owner。
 *
 * 验证"静态服务实例化"的核心不变量：并行实例状态隔离、构造注入 clock、
 * close 幂等、TTL 与有界淘汰——不靠静态字段或全局 reset。
 * 缓存命中以**结果对象引用**判定（同一对象 = 命中，新对象 = 重读）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { InstructionReader } from '../../../src/kernel/context/projectInstructions.ts';
import {
  ProjectInstructionsLoader,
  DEFAULT_INSTRUCTIONS_TTL_MS,
  MAX_INSTRUCTIONS_CACHE_KEYS,
} from '../../../src/kernel/context/projectInstructions/projectInstructionsLoader.ts';

/** 固定内容读取器：任意路径都返回 body（不依赖具体路径，跨平台稳定）。 */
const readerOf = (body: string): InstructionReader => {
  return async (): Promise<string> => body;
};

test('TTL 内命中同一结果；注入时钟过期后重读得到新对象', async () => {
  let now = 1_000;
  const loader = new ProjectInstructionsLoader(readerOf('rule'), 100, 16, () => now);
  const options = { workspaceRoot: '/ws', home: '' };
  const first = await loader.loadCached(options);
  const second = await loader.loadCached(options);
  assert.ok(first !== null);
  assert.equal(first, second, 'TTL 内第二次应命中同一缓存对象');
  now += 101;
  const third = await loader.loadCached(options);
  assert.notEqual(first, third, '过期后应重读得到新对象');
});

test('并行 loader 实例各持独立缓存，互不干扰（多 Runtime 隔离）', async () => {
  const loaderA = new ProjectInstructionsLoader(readerOf('rule-A'), 100, 16, () => 0);
  const loaderB = new ProjectInstructionsLoader(readerOf('rule-B'), 100, 16, () => 0);
  const options = { workspaceRoot: '/ws', home: '' };
  const ra = await loaderA.loadCached(options);
  const rb = await loaderB.loadCached(options);
  assert.ok(ra !== null && rb !== null);
  assert.match(ra.content, /rule-A/u);
  assert.match(rb.content, /rule-B/u, '两实例用各自注入的 reader，内容互不串');
  // A 的 close 不影响 B 的缓存。
  loaderA.close();
  const ra2 = await loaderA.loadCached(options);
  const rb2 = await loaderB.loadCached(options);
  assert.notEqual(ra, ra2, 'A close 后重读');
  assert.equal(rb, rb2, 'B 仍命中自己的缓存');
});

test('close 幂等：重复调用不抛错且都清空缓存', async () => {
  const loader = new ProjectInstructionsLoader(readerOf('rule'), 100, 16, () => 0);
  const options = { workspaceRoot: '/ws', home: '' };
  const first = await loader.loadCached(options);
  assert.ok(first !== null);
  loader.close();
  assert.doesNotThrow(() => loader.close());
  const second = await loader.loadCached(options);
  assert.notEqual(first, second, 'close 后应重读');
});

test('有界缓存：写入超过 maxKeys 时按插入序淘汰最旧键（不抛错，内容正确）', async () => {
  const loader = new ProjectInstructionsLoader(readerOf('rule'), 100, 3, () => 0);
  for (let i = 0; i < 8; i += 1) {
    await loader.loadCached({ workspaceRoot: `/ws-${String(i)}`, home: '' });
  }
  const before = await loader.loadCached({ workspaceRoot: '/ws-0', home: '' });
  const after = await loader.loadCached({ workspaceRoot: '/ws-0', home: '' });
  assert.ok(before !== null);
  assert.equal(before, after, '重新载入后再次命中新条目');
  assert.match(before.content, /rule/u);
});

test('默认 TTL/上限常量有确定值（生产路径由组合根注入）', () => {
  assert.equal(DEFAULT_INSTRUCTIONS_TTL_MS, 30_000);
  assert.equal(MAX_INSTRUCTIONS_CACHE_KEYS, 16);
});

test('close 与读取并发时，旧读取完成后不能覆盖新缓存', async () => {
  const blocked = Promise.withResolvers<void>();
  const options = { workspaceRoot: '/ws', home: '' };
  let first = true;
  const loader = new ProjectInstructionsLoader(async () => {
    if (first) {
      first = false;
      await blocked.promise;
    }
    return 'rule';
  }, 100, 16, () => 0);
  const pending = loader.loadCached(options);
  loader.close();
  const current = await loader.loadCached(options);
  blocked.resolve();
  assert.notEqual(await pending, current);
  assert.equal(await loader.loadCached(options), current);
});
