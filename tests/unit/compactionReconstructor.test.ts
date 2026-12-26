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

import { CompactionReconstructor } from '../../src/kernel/context/compaction/compactionReconstructor.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';

const msg = (role: ModelMessage['role'], content: string): ModelMessage => ({ role, content });

test('用户摘录跳过空消息，短句受条数限制，长句超出预算后仍可收录短句', () => {
  const excerpts = (messages: readonly ModelMessage[]): string[] =>
    CompactionReconstructor.rebuild(messages, undefined).split('\n').filter((line) => line.startsWith('- '));
  const empty = [msg('user', ''), msg('user', '   ')];
  assert.deepEqual(excerpts(empty), []);
  assert.equal(
    CompactionReconstructor.rebuild([msg('user', '')], undefined),
    CompactionReconstructor.rebuild([], undefined),
  );
  const short = Array.from({ length: 65 }, (_, i) => msg('user', `第${i}条`));
  assert.equal(excerpts(short).length, 60);
  const long = Array.from({ length: 10 }, (_, i) => msg('user', String(i).repeat(155)));
  const lines = excerpts([...long, msg('user', '最后一句')]);
  assert.equal(lines.length, 7);
  assert.equal(lines.at(-1), '- 最后一句');
});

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

  test('前置摘要不截断：用户信息原样保留（2026-11-10 信息保全）', () => {
    const previous = '【任务目标】把构建改成可复现的。' + 'old '.repeat(5_000);
    const summary = CompactionReconstructor.rebuild(
      [msg('user', '本轮补充约束：保留 Windows 路径')],
      previous,
    );
    assert.ok(summary.includes(previous.trim()), '上一代摘要必须逐字保留，不得裁剪');
    assert.ok(summary.includes('保留 Windows 路径'), '本轮 user 请求必须在摘要中');
    assert.ok(!summary.includes('省略'), '不得出现任何省略/截断标记');
  });
});
