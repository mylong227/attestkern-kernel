/** by-task 路由在单 entry 配置下 fail-closed（2026-11-07 审计 P1-41 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ModelRouter } from '../../src/kernel/adapters/model/modelRouter.ts';
import type { ModelPort } from '../../src/contracts/ports/model/model.ts';

const adapter: ModelPort = {
  name: 'stub',
  generate: async () => ({ text: 'ok' }),
};

test('by-task：命中「推理」但只有 1 个 entry ⇒ 报可行动配置错误（不是 TypeError）', async () => {
  const router = new ModelRouter({
    strategy: 'by-task',
    entries: [{ model: 'only', adapter }],
  });
  await assert.rejects(
    router.generate({ messages: [{ role: 'user', content: '请分析一下这个现象' }], tools: [] }),
    /by-task 命中「推理」类但只配置了 1 个 entry/u,
  );
});

test('by-task：两 entry 时命中推理选第二个；普通请求轮询', async () => {
  const seen: string[] = [];
  const make = (model: string): ModelPort => ({
    name: model,
    generate: async () => {
      seen.push(model);
      return { text: model };
    },
  });
  const router = new ModelRouter({
    strategy: 'by-task',
    entries: [
      { model: 'coder', adapter: make('coder') },
      { model: 'reasoner', adapter: make('reasoner') },
    ],
  });
  await router.generate({ messages: [{ role: 'user', content: '推理一下' }], tools: [] });
  assert.deepEqual(seen, ['reasoner']);
});
