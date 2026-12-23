/**
 * M93 工具暴露稳定杠杆（`ATTESTKERN_TOOL_EXPOSURE=monotonic`）判据。
 *
 * 背景：provider 前缀以 tools 开头——tools 数组任何字节变化都会让其后的 system+全部
 * 历史失去缓存复用。plan 模式下意图乒乓（A→B→A）每回合双向改集；monotonic 把变化
 * 收敛为「新类别首次进入派生窗时新增一次」，此后集合不变 = 字节不变（可见序 = 追加序，只随集合增长变化）。方向与 fail-safe 同构：只增 = 宁多给不少给。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';

import { ToolExposurePlanner } from '../../src/kernel/core/toolExposurePlanner.ts';
import { runtimePolicyResolver } from '../../src/kernel/config/runtimePolicyResolver.ts';
import { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import { SessionStateStore } from '../../src/kernel/core/session/sessionStateStore.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

const ENV_KEY = 'ATTESTKERN_TOOL_EXPOSURE';

afterEach(() => {
  delete process.env[ENV_KEY];
  delete process.env.ATTESTKERN_REPO_MAP;
});

test('m93-monotonic: modeFromEnv 第三模式——显式 monotonic 才启用，缺省仍 plan', () => {
  assert.equal(ToolExposurePlanner.modeFromEnv({}), 'plan');
  assert.equal(ToolExposurePlanner.modeFromEnv({ [ENV_KEY]: ' off ' }), 'off');
  assert.equal(ToolExposurePlanner.modeFromEnv({ [ENV_KEY]: ' Monotonic ' }), 'monotonic');
  assert.equal(ToolExposurePlanner.modeFromEnv({ [ENV_KEY]: 'unknown-value' }), 'plan');
});

/** 造一个工具定义。 */
const toolOf = (name: string): ToolDefinition => ({
  name,
  description: `${name} 工具`,
  parameters: { type: 'object', properties: {} },
});

test('m93-monotonic: planStable 只增——上一序 ∪ 本回合规划，升序确定性输出', () => {
  const direct = [toolOf('read_file'), toolOf('write_file'), toolOf('web_fetch'), toolOf('ask_user')];
  const fresh = {
    visible: ['web_fetch', 'ask_user'],
    deferred: ['read_file', 'write_file'],
    matchedCategories: ['web'],
    reason: 'test',
  };
  const result = ToolExposurePlanner.planStable({
    previousOrder: ['ask_user', 'read_file'],
    fresh,
    direct,
    budgetTokens: 12_000,
  });
  assert.deepEqual(
    result.visible.map((tool) => tool.name),
    ['ask_user', 'read_file', 'web_fetch'],
    '只增：read_file 保留（plan 本回合要延迟它），web_fetch 并入（追加序：新增名在尾部）',
  );
  assert.equal(result.reset, false, '无预算压力不重置');
  assert.deepEqual(result.stableOrder, ['ask_user', 'read_file', 'web_fetch']);
  assert.deepEqual(result.deferredNames, ['write_file'], '延迟 = 目录 − 稳定集');
});

test('m93-monotonic: 陈旧名剔除——插件热卸载后不占稳定集', () => {
  const direct = [toolOf('ask_user'), toolOf('read_file')];
  const fresh = { visible: ['ask_user', 'read_file'], deferred: [], matchedCategories: ['files'], reason: 't' };
  const result = ToolExposurePlanner.planStable({
    previousOrder: ['ask_user', 'read_file', 'web_fetch'],
    fresh,
    direct,
    budgetTokens: 12_000,
  });
  assert.deepEqual(
    result.stableOrder,
    ['ask_user', 'read_file'],
    'web_fetch 已不在 live 目录，必须剔除',
  );
});

test('m93-monotonic: 预算压力整组重置——一次断裂对齐当前回合相关集', () => {
  const direct = [toolOf('ask_user'), toolOf('read_file'), toolOf('web_fetch')];
  // 预算 1 token：合并集（3 个工具）必溢出 ⇒ 重置为本回合规划（ask_user 恒可见不被挤）。
  const fresh = { visible: ['ask_user', 'read_file'], deferred: ['web_fetch'], matchedCategories: ['files'], reason: 't' };
  const result = ToolExposurePlanner.planStable({
    previousOrder: ['ask_user', 'read_file', 'web_fetch'],
    fresh,
    direct,
    budgetTokens: 1,
  });
  assert.equal(result.reset, true, '预算压力必须重置');
  assert.deepEqual(
    result.visible.map((tool) => tool.name),
    ['ask_user'],
    '重置 = 本回合规划的预算内可见集（预算 1 只剩恒可见 ask_user）',
  );
  assert.deepEqual(result.stableOrder, ['ask_user'], '重置后稳定序对齐本回合');
});

/** 测试工具目录：files 类（read/write_file）+ web 类（web_fetch/search）+ 恒可见通道。 */
const CATALOG: readonly ToolDefinition[] = [
  toolOf('tool_search'),
  toolOf('ask_user'),
  toolOf('read_file'),
  toolOf('write_file'),
  toolOf('web_fetch'),
  toolOf('web_search'),
];

/** 可控目录端口（listDirect 优先读取）。 */
class CatalogTools implements ToolPort {
  public readonly name = 'catalog';

  /** @returns 空全集。 */
  public list(): readonly never[] {
    return [];
  }

  /** @returns 受控目录。 */
  public listDirect(): readonly ToolDefinition[] {
    return CATALOG;
  }

  /**
   * @param call 调用。
   * @returns 成功结果。
   */
  public async execute(call: ToolCall): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

test('m93-monotonic: 端到端乒乓——跨回合只增不反转，集合稳定后字节不变', async () => {
  process.env[ENV_KEY] = 'monotonic';
  process.env.ATTESTKERN_REPO_MAP = '0';
  const sessionStates = new SessionStateStore();
  const SESSION = 's-m93-pingpong';
  /** 每回合首个主请求收到的工具名序列（主循环节拍：工具步 → 文本步收敛）。 */
  const captured: string[][] = [];
  let mainCalls = 0;
  const model: ModelPort = {
    name: 'm93-echo',
    generate: async (request: ModelRequest): Promise<ModelOutput> => {
      if (request.role !== undefined && request.role !== 'executor') {
        return { text: 'ok' };
      }
      mainCalls += 1;
      // 每个 turnOf = 一次 StepRunner.run = 恰一个主请求 ⇒ 逐请求捕获即逐回合捕获。
      captured.push(request.tools.map((tool) => tool.name));
      return { toolCalls: [{ id: `m93-${String(mainCalls)}`, name: 'read_file', arguments: {} }] };
    },
  };
  const turnOf = async (prompt: string): Promise<void> => {
    const log = new AppendOnlyEventLog();
    const recorder = new SessionRecorder(log, new SilentEventPort(), SESSION);
    recorder.user(prompt);
    const runner = new StepRunner({
      model,
      tools: new CatalogTools(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      repoMapContext: new RepoMapContextEngine(),
      // 阶段4-d-5：exposeByRelevance 走注入的 flags 快照（core 不读进程 env）。
      flags: runtimePolicyResolver.resolve(process.env),
      recorder,
      sessionId: SESSION,
      sessionState: sessionStates.of(SESSION),
    });
    await runner.run({ sessionId: SESSION, workspaceRoot: process.cwd() });
  };
  await turnOf('帮我读取文件内容并写入总结。');
  const filesTurn = captured[0] ?? [];
  await turnOf('抓取网页 https://example.com 并给出摘要。');
  const webTurn = captured[1] ?? [];
  await turnOf('再读一个文件。');
  const filesAgain = captured[2] ?? [];

  assert.ok(filesTurn.includes('read_file'), 'files 意图必须给文件工具');
  assert.ok(!filesTurn.includes('web_fetch'), '本回合不给 web 工具（plan 语义裁剪）');
  assert.ok(webTurn.includes('web_fetch'), 'web 意图必须并入 web 工具');
  const missing = filesTurn.filter((name) => !webTurn.includes(name));
  assert.deepEqual(missing, [], 'monotonic 只增：web 回合的集合必须是 files 回合的超集');
  assert.deepEqual(
    filesAgain,
    webTurn,
    '回到 files 意图时集合不变 ⇒ 字节不变（稳定收敛；plan 模式此处会反转裁剪）',
  );
});
