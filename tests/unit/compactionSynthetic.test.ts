/**
 * 压缩重建器 vs 合成 user 消息（2026-11-08 审计 P1）。
 *
 * 组装器把回合 diff / 工具附件 / 回滚说明投影成 `role:'user'`；重建器把它们当
 * 「用户原始请求」会把真正的任务陈述挤出摘录窗口。本判据钉住：
 *  - 合成消息不进入「任务目标」段；
 *  - 真实请求数量超过窗口时，**最早一条**与最新若干条都在。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { CompactionReconstructor } from '../../src/kernel/context/compaction/compactionReconstructor.ts';
import { SyntheticUserMessages } from '../../src/kernel/context/syntheticUserMessages.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';

const msg = (role: ModelMessage['role'], content: string): ModelMessage => ({ role, content });

describe('CompactionReconstructor：合成 user 消息（2026-11-08 审计 P1）', () => {
  test('真实请求 + assistant + 6 条 diff 回灌：真实请求仍在产物里', () => {
    const real = '把配置改成 YAML，并保证 npm test 全绿（任务编号 2026-11-08）';
    const fresh: ModelMessage[] = [
      msg('user', real),
      msg('assistant', '我先看现有配置。'),
      ...Array.from({ length: 6 }, (_, index) =>
        msg(
          'user',
          `${SyntheticUserMessages.TURN_DIFF_PREFIX}\n--- a/file${String(index)}.ts\n+++ b/file${String(index)}.ts`,
        ),
      ),
    ];
    const summary = CompactionReconstructor.rebuild(fresh, undefined);
    assert.ok(summary.includes(real), '真实任务陈述必须留在重建产物中');
    const goal = summary.split('【任务目标（用户原始请求）】')[1] ?? '';
    assert.ok(!goal.includes(SyntheticUserMessages.TURN_DIFF_PREFIX), 'diff 回灌不是用户请求');
    assert.ok(!goal.includes('file0.ts'), '合成消息正文不得进入任务目标段');
  });

  test('工具附件与回滚说明同属合成消息，全部被过滤', () => {
    const fresh: ModelMessage[] = [
      msg('user', `${SyntheticUserMessages.TOOL_ATTACHMENT_PREFIX} shot.png`),
      msg('user', `${SyntheticUserMessages.SYSTEM_NOTE_PREFIX} 会话已回滚到检查点`),
      msg('user', '真正请求：修好登录超时'),
      msg('assistant', '收到。'),
    ];
    const summary = CompactionReconstructor.rebuild(fresh, undefined);
    assert.ok(summary.includes('真正请求：修好登录超时'));
    assert.ok(!summary.includes(SyntheticUserMessages.TOOL_ATTACHMENT_PREFIX));
    assert.ok(!summary.includes('会话已回滚到检查点'));
  });

  test('短首行 + 长正文：中段约束仍被摘录（全局按句长选择）', () => {
    const long =
      '第1轮。\n' +
      `${'边界句。'.repeat(150)}\n` +
      '约束 C1：禁止导出密钥。事实 F1=v1。\n' +
      `${'尾句。'.repeat(150)}`;
    const summary = CompactionReconstructor.rebuild([msg('user', long), msg('assistant', '收到')], undefined);
    assert.ok(summary.includes('禁止导出密钥'), '中段约束句应被摘录');
    assert.ok(summary.includes('F1=v1'), '中段事实应被摘录');
  });

  test('长消息按句切分：中间轮次长段落里的短约束句仍被摘录', () => {
    const long = `${'很长的背景说明'.repeat(40)}。\n第二段：部署窗口为周五。\n禁止导出密钥。`;
    const fresh: ModelMessage[] = [
      msg('user', '任务目标-保留'),
      msg('assistant', '收到'),
      ...Array.from({ length: 8 }, (_, index) => msg('user', `轮次-${String(index)}-补充`)),
      msg('user', long),
      msg('assistant', '收到'),
      ...Array.from({ length: 4 }, (_, index) => msg('user', `尾部-${String(index)}`)),
    ];
    const summary = CompactionReconstructor.rebuild(fresh, undefined);
    assert.ok(summary.includes('部署窗口为周五'), '长消息后续行里的短句也应进入扫描窗口');
    assert.ok(summary.includes('禁止导出密钥'), '后续行的约束句应被摘录');
  });

  test('超过 5 条真实请求时：目标段保最早+最新 4 条，短约束摘录不丢中间条目', () => {
    const fresh: ModelMessage[] = [
      msg('user', '最早任务目标-保留'),
      ...Array.from({ length: 6 }, (_, index) =>
        msg('user', `后续补充-${String(index + 1)}-约束`),
      ),
    ];
    const summary = CompactionReconstructor.rebuild(fresh, undefined);
    assert.ok(summary.includes('最早任务目标-保留'), '最早一条必须保留');
    assert.ok(summary.includes('后续补充-6-约束'), '最新一条必须保留');
    assert.ok(summary.includes('后续补充-3-约束'), '最新 4 条（3..6）必须保留');
    // 2026-11-15 M79：中间短约束由「用户指令摘录」保留（此前会被折叠掉，实测事实保留 4/60）。
    assert.ok(summary.includes('后续补充-1-约束'), '中间短约束应由指令摘录保留');
    assert.ok(summary.includes('后续补充-2-约束'));
  });
});
