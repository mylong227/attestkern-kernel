/**
 * 单元测试：压缩确定性重建器（2026-11-03 盘点 BLOCKER 修复的核心部件）。
 *
 * `CompactionReconstructor` 是纯函数：同输入逐字节同输出、零模型调用。
 * 这里锁三条性质：
 *  - 确定性：同输入两次重建逐字节相同；
 *  - user 保真（m6-compaction-never-drops-user 的单元面）：折叠段里的 user 请求
 *    原文必然出现在产物中（旧 LLM 摘要路径可丢 user 请求，AUDIT §4.2 复现）；
 *  - 增量重建：种子（前缀摘要）+ 新增段 = 旧事实 + 新事实，且不重复喂种子段。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { CompactionReconstructor } from '../../src/kernel/context/compactionReconstructor.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';

const msg = (role: ModelMessage['role'], content: string): ModelMessage => ({ role, content });

describe('CompactionReconstructor', () => {
  test('确定性：同输入两次重建逐字节相同', () => {
    const fresh = [
      msg('user', '请把配置文件改成 YAML 格式，验收标准是现有用例全绿'),
      msg('assistant', '我先读取现有配置。'),
      msg('assistant', '已改为 YAML，测试 12/12 通过。'),
    ];
    assert.equal(
      CompactionReconstructor.rebuild(fresh, undefined),
      CompactionReconstructor.rebuild(fresh, undefined),
    );
  });

  test('user 保真：任务目标（user 原文）必然出现在产物中', () => {
    const magic = '魔法数字 42731';
    const fresh = [
      msg('user', `请记住${magic}，之后所有输出都要带上它`),
      msg('assistant', '好的，已记住。'),
      msg('tool', '工具结果……'),
    ];
    const summary = CompactionReconstructor.rebuild(fresh, undefined);
    assert.ok(summary.includes('42731'), 'user 请求原文必须保留在重建产物里');
    assert.ok(summary.includes('【任务目标'));
  });

  test('增量重建：种子原样前置，新增段只摘录新增内容', () => {
    const fresh = [msg('assistant', '新增段里的一条进展')];
    const summary = CompactionReconstructor.rebuild(fresh, '前缀段摘要：已完成 A 与 B');
    assert.ok(summary.startsWith('【前期摘要】\n前缀段摘要：已完成 A 与 B'));
    assert.ok(summary.includes('新增段里的一条进展'));
  });

  test('截断标注：超长 user 请求被截断且标注字数（预算可控）', () => {
    const long = 'x'.repeat(3_000);
    const summary = CompactionReconstructor.rebuild([msg('user', long)], undefined);
    assert.ok(summary.length < 2_500);
    assert.match(summary, /\[截断 \d+ 字\]/);
  });

  test('空折叠段：如实说明而非模型式占位（不可降级）', () => {
    const summary = CompactionReconstructor.rebuild([msg('tool', '只有工具内容')], undefined);
    assert.ok(summary.includes('没有用户请求'));
    assert.notEqual(summary.trim(), '[历史已省略]');
  });

  test('前置摘要种子有界：连续 40 轮增量重建不单调发散（2026-11-10 内存审计）', () => {
    let summary = '【任务目标】把构建改成可复现的。' + 'old'.repeat(5_000);
    assert.ok(summary.length > 12_000, '种子本身超过上限才进入裁剪路径');
    for (let round = 0; round < 40; round += 1) {
      summary = CompactionReconstructor.rebuild(
        [msg('user', `第 ${String(round)} 轮补充约束 ${'y'.repeat(500)}`)],
        summary,
      );
      assert.ok(
        summary.length <= 20_000,
        `第 ${String(round)} 轮摘要必须有界（实际 ${String(summary.length)}）`,
      );
    }
    assert.match(summary, /前段摘要省略 \d+ 字/u, '裁剪必须如实标注省略量');
    assert.match(summary, /任务目标/u, '头部（任务目标）必须保留');
  });
});
