/**
 * M88：兜底摘要请求**沿用主请求的工具数组**（provider 前缀缓存连续性）。
 *
 * provider 序列化 prompt 中 tools 位于 system 与全部消息之前——tools 变一个字节，可复用
 * 前缀就从 0 算起。`finalize` 兜底请求是整个会话最大的 prompt；旧实现传 `tools: []`，
 * tools+system+历史全段按全价重算。现在沿用主请求同一数组；交接指令已明示「不要再调用
 * 工具」，模型仍试图调工具时按原口径（无工具）回退一次——兜底语义（必然拿到文本或
 * undefined）不变，两次用量都如实入账。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { StepRunner } from '../../src/kernel/core/stepRunner.ts';
import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../src/kernel/core/turn/turnPolicy.ts';
import { SessionRecorder } from '../../src/kernel/core/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import { HarnessTexts } from '../../src/kernel/util/harnessTexts.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ToolCall, ToolDefinition, ToolPort, ToolResult } from '../../src/contracts/ports/tool/tool.ts';

/** 兜底交接指令（判别「兜底请求 vs 主步请求」的唯一锚点：末条消息内容）。 */
const HANDOFF = HarnessTexts.runtime('finalizeHandoffPrompt');

/** 单工具目录：让主请求的 tools 数组非空（沿用判据的前提）。 */
class SingleToolPort implements ToolPort {
  public readonly name = 'single-tool';

  /** @returns 单个最小工具定义。 */
  public list(): readonly never[] {
    return [];
  }

  /** @returns 单个最小工具定义（`listDirect` 优先读取）。 */
  public listDirect(): readonly ToolDefinition[] {
    const tool: ToolDefinition = {
      name: 'read_file',
      description: '读取文件内容。',
      parameters: { type: 'object', properties: {} },
    };
    return [tool];
  }

  /**
   * @param call 工具调用。
   * @returns 成功结果。
   */
  public async execute(call: ToolCall): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

/** 判别请求是否为兜底摘要（末条 user 消息内容 = 交接指令）。 */
const isFinalizeRequest = (request: ModelRequest): boolean => {
  const last = request.messages[request.messages.length - 1];
  return last?.role === 'user' && last.content === HANDOFF;
};

interface CapturedRequest {
  readonly tools: ReadonlyArray<{ readonly name: string }>;
  readonly finalize: boolean;
}

/** 记录请求形态的假模型：主步空响应，兜底请求按脚本应答。 */
class ScriptedModel implements ModelPort {
  public readonly name = 'scripted-finalize';
  /** 收到的全部请求形态（tools 长度 + 是否兜底）。 */
  public readonly requests: CapturedRequest[] = [];
  /** 兜底请求（带 tools）应答脚本：'text' 直接产出文本；'tools' 违规发起工具调用。 */
  public finalizeBehavior: 'text' | 'tools' = 'text';

  /**
   * @param request 模型请求。
   * @returns 主步空响应；兜底请求按脚本应答。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.requests.push({ tools: request.tools, finalize: isFinalizeRequest(request) });
    if (!isFinalizeRequest(request)) {
      return {};
    }
    // 「违规调工具」只模拟带工具的兜底请求；回退段（tools 为空）模拟模型只能输出文本。
    if (this.finalizeBehavior === 'tools' && request.tools.length > 0) {
      const call: ToolCall = { id: 'call-finalize-1', name: 'read_file', arguments: {} };
      return { toolCalls: [call] };
    }
    return { text: '兜底结论：任务已完成。' };
  }
}

/** 组装 StepRunner + TurnRunner（主步恒空响应 → 跑满 maxSteps → 兜底摘要）。 */
const rigOf = (
  recorder: SessionRecorder,
  model: ScriptedModel,
): { readonly running: Promise<unknown>; readonly runner: TurnRunner } => {
  const stepRunner = new StepRunner({
    model,
    tools: new SingleToolPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId: 's-finalize-tools',
  });
  const runner = new TurnRunner({ stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 2 }) });
  return {
    runner,
    running: runner.run({ sessionId: 's-finalize-tools', workspaceRoot: process.cwd() }),
  };
};

test('兜底摘要沿用主请求的 tools 数组：模型直接产出文本 ⇒ 单次调用、前缀连续', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 's-finalize-tools');
  const model = new ScriptedModel();
  model.finalizeBehavior = 'text';
  const { running } = rigOf(recorder, model);
  await running;

  const finalizeRequests = model.requests.filter((request) => request.finalize);
  assert.equal(finalizeRequests.length, 1, '模型直接产出文本时兜底只发一次请求');
  assert.equal(finalizeRequests[0]?.tools.length, 1, '兜底请求必须沿用主请求的工具数组（非空）');
  const assistant = log
    .all()
    .find((event) => event.type === 'assistant' && String((event.payload as { content?: string }).content ?? '').includes('兜底结论'));
  assert.ok(assistant !== undefined, '兜底文本必须落事件流');
});

test('模型仍调工具 ⇒ 无工具回退一次并拿到文本（两段式）', async () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 's-finalize-tools');
  const model = new ScriptedModel();
  model.finalizeBehavior = 'tools';
  const { running } = rigOf(recorder, model);
  await running;

  const finalizeRequests = model.requests.filter((request) => request.finalize);
  assert.equal(finalizeRequests.length, 2, '违规调工具后必须回退重试一次');
  assert.equal(finalizeRequests[0]?.tools.length, 1, '第一段沿用主请求工具数组');
  assert.equal(finalizeRequests[1]?.tools.length, 0, '回退段必须是无工具请求（原兜底语义）');
  const assistant = log
    .all()
    .find((event) => event.type === 'assistant' && String((event.payload as { content?: string }).content ?? '').includes('兜底结论'));
  assert.ok(assistant !== undefined, '回退后必须拿到文本');
});

test('无主请求历史时兜底保持原形态（tools 为空数组）', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 's-finalize-tools');
  const model = new ScriptedModel();
  const stepRunner = new StepRunner({
    model,
    tools: new SingleToolPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId: 's-finalize-tools',
  });
  const text = await stepRunner.finalize();
  assert.equal(text, '兜底结论：任务已完成。', '无历史时兜底仍产出文本');
  assert.deepEqual(
    model.requests.map((request) => request.tools.length),
    [0],
    'lastRequestTools 缺省 ⇒ tools 为空数组（原形态）',
  );
});
