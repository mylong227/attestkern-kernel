/**
 * 契约测试：压缩确定性重建（m6-compaction-deterministic / m6-compaction-never-drops-user）。
 *
 * 旧实现（修复前）的两条生产级缺陷（AUDIT §4.2 已复现）：
 *  1. 压缩依赖一次 LLM 摘要——模型失败/无文本时产出占位摘要，压缩名义成功实则失忆；
 *     同一输入两次压缩也可能不同（采样噪声），压缩产物不可回归、不可字节比对；
 *  2. 压缩产物可能不含任何 user 消息（最近轮为 assistant、user 请求更早被折叠）——
 *     用户原始请求连同工具结果一起消失，无 degraded 标记。
 *
 * 本文件经公开入口（`src/index.ts` + 配置驱动的真实运行时）锁两条判据：
 *  - `m6-compaction-deterministic`：同一会话脚本跑两次，模型看到的投影逐字节相同，
 *    且压缩过程**零模型调用**（全部请求都带工具 spec——压缩摘要请求带 role:'compactor'
 *    且不带工具，用该特征证明它不再发生）；
 *  - `m6-compaction-never-drops-user`：user 请求被折叠进 head 后，其原文仍经重建摘要
 *    存活于后续每一轮投影。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import type { ModelOutput, ModelPort, ToolPort } from '../../src/index.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
process.env.ATTESTKERN_REPO_MAP = '0';

const MAGIC = '魔法数字 42731';
/** 每条 ~600 字符的填充文本，保证 2~3 步内越过 2000 token 压缩阈值。 */
const filler = (tag: string): string =>
  `${tag}: ${'内容样本'.repeat(400)}（结尾标记 ${tag}-END）`;

interface RunOutcome {
  /** 每轮主循环投影（带工具 spec 的请求才算主循环）的稳定序列化。 */
  readonly projections: string[];
  /** 模型收到的请求总数（含不带工具的辅助调用）。 */
  readonly totalModelCalls: number;
  /** 辅助（无工具）请求的 role 列表：修复前压缩摘要以 role:compactor 出现在这里。 */
  readonly auxiliaryRoles: string[];
}

/**
 * 跑一次「长内容 + 工具 + 收敛」的会话：显式 `compactionMaxTokens: 2000` 钉死预算，
 * 确保压缩在会话中期真实触发（不是 mock 出来的压缩调用）。
 */
const runOnce = async (): Promise<RunOutcome> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-compaction-'));
  const storage = new MemoryStorage();
  const projections: string[] = [];
  let step = 0;
  let totalCalls = 0;
  const auxiliaryRoles: string[] = [];
  const model: ModelPort = {
    name: 'scripted',
    generate: async (request): Promise<ModelOutput> => {
      totalCalls += 1;
      if (request.tools.length === 0) {
        // 修复前：压缩摘要请求（role='compactor'、无工具）会落到这里；回合结束后的
        // 记忆蒸馏（role='memory'）也是无工具调用——合法辅助，按 role 记录待断言。
        auxiliaryRoles.push(request.role ?? '(none)');
        return { text: 'ok' };
      }
      projections.push(JSON.stringify(request.messages));
      step += 1;
      if (step <= 4) {
        return {
          toolCalls: [{ id: `c${String(step)}`, name: 'note', arguments: { text: filler(`t${String(step)}`) } }],
        };
      }
      return { text: `完成。${MAGIC}` };
    },
  };
  const tools: ToolPort = {
    name: 'note',
    list: () => [
      {
        name: 'note',
        description: '记录笔记',
        parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      },
    ],
    execute: async (call) => ({
      callId: call.id,
      ok: true,
      output: `noted: ${String(call.arguments['text'] ?? '').slice(0, 40)}`,
    }),
  };
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 8,
      model,
      storage,
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
      compactionMaxTokens: 2000,
      compactionKeepRecent: 2,
    });
    await new Agent(await Runtime.createRuntime(config)).runTask(`请记住${MAGIC}，跑完笔记流程后告诉我`);
    return { projections, totalModelCalls: totalCalls, auxiliaryRoles };
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

test('m6-compaction-deterministic：同一脚本两次运行，投影逐字节相同', async () => {
  const first = await runOnce();
  const second = await runOnce();
  assert.ok(first.projections.length >= 3, '会话应有多轮投影');
  assert.deepEqual(first.projections, second.projections, '压缩必须可字节回归（同输入同产物）');
});

test('m6-compaction-deterministic：压缩过程零模型调用', async () => {
  const outcome = await runOnce();
  // 修复前：压缩摘要请求以 role:'compactor'、无工具发往模型。确定性重建后辅助请求
  // 只允许记忆蒸馏（role='memory'）。
  assert.equal(
    outcome.auxiliaryRoles.filter((role) => role === 'compactor').length,
    0,
    '压缩摘要不得调用模型（不得出现 role=compactor 的请求）',
  );
  assert.equal(
    outcome.totalModelCalls,
    outcome.projections.length + outcome.auxiliaryRoles.length,
    '模型调用数 = 主循环步数 + 合法辅助（蒸馏）',
  );
});

test('m6-compaction-never-drops-user：user 请求被折叠后原文仍存活于投影', async () => {
  const outcome = await runOnce();
  // 压缩触发后：重建摘要以【任务目标（用户原始请求）】前缀注入投影，此后 user 请求
  // 不再以独立消息存在也永不消失。断言两层：
  //  1) 存在带重建摘要标记的投影（压缩真实发生过，不是 mock）；
  //  2) 最后一条主循环投影含 user 原文（修复前：可产出零 user 消息的压缩结果）。
  const withRebuiltSummary = outcome.projections.filter((projection) =>
    projection.includes('【任务目标（用户原始请求）】'),
  );
  assert.ok(withRebuiltSummary.length >= 1, '压缩必须真实触发且产物带重建摘要');
  const finalProjection = outcome.projections[outcome.projections.length - 1] ?? '';
  assert.ok(finalProjection.includes('42731'), '压缩后的最新投影必须保住用户原始请求');
});
