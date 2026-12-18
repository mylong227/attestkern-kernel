/**
 * 单会话超长 soak（M90 补压测缺口）：多会话 soak（`memorySoak.stress`）覆盖并发与
 * 跨会话场景，但**单会话内长历史**从未被压过——事件日志随会话线性增长（事实源，
 * 属有界风险而非泄漏），真正的护栏是：
 *  A. 吞吐线性：N 回合总时长不得出现 O(历史²) 级爆炸（每步对全历史的扫描/序列化
 *     曾是本仓最高频缺陷形态，见 TokenEstimator / ToolCallPairs 的 O(n²) 修复）；
 *  B. 堆中**历史之外**的驻留有界：gc 后的堆增长必须与历史体积同数量级
 *     （抓「每请求整份拷贝滞留」类回归）；
 *  C. 终态干净：登记全部释放、历史可读、同会话可继续 resume。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import {
  Agent,
  AutoApproval,
  ConfigFactory,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
  type ModelPort,
  type ToolPort,
} from '../../src/index.ts';

/** 显式 gc（stress 配置已加 --expose-gc）；无 gc 时退化为直接读数。 */
const heapUsed = (): number => {
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  return process.memoryUsage().heapUsed;
};

/** 单回合工具结果的填充体积（字节量级：让历史真实变大，不是空转）。 */
const filler = (tag: string): string => `r:${tag}:${'x'.repeat(2048)}`;

test('stress.single-session-soak：单会话 60 回合（含工具步），吞吐线性 + 堆驻留有界 + 终态干净', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-stress-single-'));
  try {
    let mainCalls = 0;
    const model: ModelPort = {
      name: 'single-soak',
      generate: async (request): Promise<ModelOutputAlias> => {
        // 辅助调用（记忆蒸馏/压缩摘要，role 非 executor）直接回文本，不占主循环节拍。
        if (request.role !== undefined && request.role !== 'executor') {
          return { text: 'ok' };
        }
        mainCalls += 1;
        // 每回合第 1 步发起工具调用，第 2 步产文本收敛（工具结果体积让历史真实增长）。
        return mainCalls % 2 === 1
          ? { toolCalls: [{ id: `call-${String(mainCalls)}`, name: 'nop', arguments: { n: mainCalls } }] }
          : { text: `第 ${String(Math.ceil(mainCalls / 2))} 回合完成` };
      },
    };
    const tools: ToolPort = {
      name: 'nop',
      list: () => [{ name: 'nop', description: 'noop', parameters: { type: 'object', properties: {} } }],
      execute: async (call) => ({ callId: call.id, ok: true, output: filler(call.id) }),
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 3,
      model,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const agent = new Agent(await Runtime.createRuntime(config));
    const before = heapUsed();
    const started = Date.now();
    const SESSION = 'soak-single';
    const TURNS = 60;
    let lastSteps = 0;
    for (let turn = 0; turn < TURNS; turn += 1) {
      const prompt = `soak 任务 ${String(turn)}`;
      // 首轮起会话；后续 resume（逐轮水合全量历史 + 全量回存——真实长会话形态）。
      const result =
        turn === 0 ? await agent.runTask(prompt, undefined, undefined, SESSION) : await agent.resume(SESSION, prompt);
      lastSteps = result.steps;
    }
    const elapsedMs = Date.now() - started;
    const events = await agent.eventsOf(SESSION);
    const historyChars = events.reduce((sum, event) => sum + JSON.stringify(event).length, 0);
    const growth = heapUsed() - before;

    assert.ok(
      lastSteps >= 2,
      `每回合必须走满工具步 + 文本步（末回合 steps=${String(lastSteps)}）`,
    );
    // A. 吞吐线性：180 请求量级在 25s 内完成（mock 模型下正常 < 5s；翻倍即有 O(n²) 嫌疑）。
    assert.ok(
      elapsedMs < 25_000,
      `60 回合耗时 ${String(elapsedMs)}ms 超预算——查每步对全历史的 O(n²) 扫描`,
    );
    // B. 历史之外的驻留有界：gc 后堆增长 < 历史体积 × 64（宽松数量级护栏）。
    //    历史本身 ~0.5MB 量级 ⇒ 护栏 ~32MB；抓「每请求整份拷贝滞留」类回归。
    assert.ok(
      growth < Math.max(64 * 1024 * 1024, historyChars * 64),
      `堆增长 ${String(Math.round(growth / 1024 / 1024))}MB 相对历史 ${String(Math.round(historyChars / 1024))}KB 异常`,
    );
    // C. 终态干净：登记释放、历史可读、同会话可继续续跑。
    assert.equal(agent.runningSessionIds().length, 0, '会话收尾必须释放登记');
    assert.ok(
      events.length > TURNS * 2,
      `全部回合的事件必须可读（实测 ${String(events.length)} / 下界 ${String(TURNS * 2)}）`,
    );
    const resumed = await agent.resume(SESSION, 'soak 收尾');
    assert.ok(resumed.finalText !== undefined, '长会话后同会话必须可继续 resume');
    const continued = await agent.eventsOf(SESSION);
    assert.ok(continued.length > events.length, '续跑必须追加新事件');
    assert.deepEqual(continued.slice(0, events.length), events, '续跑必须保留全部历史事件');
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/** 本文件只消费 ModelPort 的输出形状（避免直接依赖契约类型路径）。 */
type ModelOutputAlias = { text?: string; toolCalls?: ReadonlyArray<{ id: string; name: string; arguments: Record<string, unknown> }> };
