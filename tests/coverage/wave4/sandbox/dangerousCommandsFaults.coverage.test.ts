/**
 * `DangerousCommands` 的**单一真源加载失败**补测（wave4 / sandbox）。
 *
 * 规则表必须 fail-closed：JSON 非法 / 形状不符 / 旗标组为空都当场抛错，绝不退化成空表
 * （空表意味着所有危险命令静默放行）。这些路径没有构造注入缝，只能替换 `node:fs.readFileSync`
 * 的返回值——模块级默认实例在桩生效前已用真实文件构造完成，故不影响其它用例。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const fsState = vi.hoisted(() => ({ content: undefined as string | undefined }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readFileSync = actual.readFileSync as (...args: unknown[]) => unknown;
  return {
    ...actual,
    readFileSync: (...args: unknown[]): unknown =>
      fsState.content === undefined ? readFileSync(...args) : fsState.content,
  };
});

import { DangerousCommands } from '../../../../src/kernel/adapters/sandbox/dangerousCommands.ts';

test('非法 JSON：加载即抛错（含文件路径与解析原因）', () => {
  fsState.content = '{ not json';
  try {
    assert.throws(
      () => new DangerousCommands(),
      (error: unknown) =>
        error instanceof Error && /不是合法 JSON/u.test(error.message) && /dangerous-commands\.json/u.test(error.message),
    );
  } finally {
    fsState.content = undefined;
  }
});

test('形状不符：缺少 patterns/flagSets 或类型错误即抛错', () => {
  const invalidShapes = [
    '{"patterns":[]}',
    '{"flagSets":[]}',
    '{"patterns":"rm -rf","flagSets":[]}',
    '{"patterns":[],"flagSets":[{"command":"rm","label":"x"}]}',
  ];
  try {
    for (const content of invalidShapes) {
      fsState.content = content;
      assert.throws(
        () => new DangerousCommands(),
        /结构非法/u,
        `形状 ${content} 必须被拒`,
      );
    }
  } finally {
    fsState.content = undefined;
  }
});

test('空旗标组：即使形状合法也拒绝加载（fail-closed）', () => {
  const invalidGroups = [
    '{"patterns":[],"flagSets":[{"command":"rm","label":"x","all":[]}]}',
    '{"patterns":[],"flagSets":[{"command":"rm","label":"x","all":[[]]}]}',
  ];
  try {
    for (const content of invalidGroups) {
      fsState.content = content;
      assert.throws(() => new DangerousCommands(), /空旗标组/u, content);
    }
  } finally {
    fsState.content = undefined;
  }
});

test('合法真源：加载后可匹配（对照桩关闭后的真实数据）', () => {
  const rules = new DangerousCommands();
  assert.ok(rules.defaults().length > 0);
  assert.equal(rules.match('rm -rf /'), 'rm -rf');
});
