// 工具名单一来源判据（M23 断线清偿：toolNames.ts 头注承诺的本文件此前不存在——
// 「单一来源」长期零回归保护，消费侧 9 处字面量漂移正是它本该拦的）。
//
// 三条断言：
//  A. 已注册 ⊆ 本表：ConfigFactory.build 默认路径（即 ConfigToolRegistry.defaultTools 全条件
//     分支的恒开子集）注册出的每个工具名都取自 TOOL_NAMES 值；
//  B. 本表自洽：值唯一（无重复 slug）且形态合法（模型可见的注册标识，小写 + 下划线）；
//  C. 漂移哨兵：写类振荡守卫（loopGuard）不再自持第二套字面量——
//     其判定经 TOOL_NAMES 派生（MUTATING_TOOLS 危险集已在 toolGate 收敛，此处钉写类侧）。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { TOOL_NAMES, MUTATING_TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import type { OmniHarnessConfig } from '../../src/contracts/ports/config/omniHarnessConfig.ts';

test('A. 已注册 ⊆ 本表：默认路径全部工具名都取自 TOOL_NAMES', () => {
  const resolved = ConfigFactory.build({
    workspaceRoot: process.cwd(),
    model: new MockModel(),
  } as unknown as OmniHarnessConfig);
  const values = new Set<string>(Object.values(TOOL_NAMES));
  const registered = resolved.tools.list().map((definition) => definition.name);
  assert.ok(registered.length >= 30, `默认注册数异常：${String(registered.length)}`);
  const outside = registered.filter((name) => !values.has(name));
  assert.deepEqual(outside, [], `以下工具名不在 TOOL_NAMES 表内（漏登记）：${outside.join(', ')}`);
});

test('B. 本表自洽：值唯一 + 形态合法（小写 slug）', () => {
  const entries = Object.entries(TOOL_NAMES);
  assert.ok(entries.length >= 50, `常量表条目异常：${String(entries.length)}`);
  const seen = new Set<string>();
  for (const [key, value] of entries) {
    assert.ok(!seen.has(value), `工具名值重复：${value}（键 ${key}）`);
    seen.add(value);
    assert.match(value, /^[a-z][a-z0-9_]*$/u, `工具名形态非法：${value}`);
  }
});

test('C. 漂移哨兵：loopGuard 写类口径经 TOOL_NAMES 派生（不再自持第二套字面量）', () => {
  const loopGuard = readFileSync(
    join(fileURLToPath(new URL('.', import.meta.url)), '../../src/kernel/core/loop/loopGuard.ts'),
    'utf8',
  );
  assert.ok(loopGuard.includes('TOOL_NAMES'), 'loopGuard 应从 TOOL_NAMES 派生写类口径');
  assert.ok(
    !loopGuard.includes("new Set(['edit'"),
    'loopGuard 不得自持工具名字面量（改工具名时这里会静默漏改）',
  );
});

test('D. 写类登记：会落盘的工具必须在 MUTATING_TOOL_NAMES（审计 P0 回归）', () => {
  // sketch_write 真实 writeFile 到 `.omniharness/sketches/`——漏登记会让 plan 模式只读
  // 承诺、监督 safe/locked 否决、调度器串行屏障三处同时静默失效。
  assert.ok(
    MUTATING_TOOL_NAMES.has(TOOL_NAMES.sketchWrite),
    'sketch_write 会落盘，必须在 MUTATING_TOOL_NAMES',
  );
  // 反向哨兵：只读工具不得混进写类表（否则只读调用被无谓串行/拦截）。
  for (const readOnly of [
    TOOL_NAMES.readFile,
    TOOL_NAMES.grep,
    TOOL_NAMES.glob,
    TOOL_NAMES.viewImage,
    TOOL_NAMES.memorySearch,
  ]) {
    assert.equal(MUTATING_TOOL_NAMES.has(readOnly), false, `只读工具不应在写类表: ${readOnly}`);
  }
});
