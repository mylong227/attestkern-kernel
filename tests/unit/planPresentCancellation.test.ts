/**
 * `plan_present` 的取消语义（2026-11-22 收敛）：
 * 等审批期间按停止必须立即收尾，并清理挂起提问——旧实现裸 `await responder.ask`，
 * Stop 键在计划审批阶段无效。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { EventFactoryPort } from '../../src/contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import type { PlanPort } from '../../src/contracts/ports/runtime/plan/planPort.ts';
import type { PlanState } from '../../src/contracts/ports/runtime/plan/planState.ts';
import type { PlanStatus } from '../../src/contracts/ports/runtime/plan/planStatus.ts';
import type { AskAnswer } from '../../src/contracts/ports/runtime/userResponder/askAnswer.ts';
import type { AskQuestion } from '../../src/contracts/ports/runtime/userResponder/askQuestion.ts';
import type { UserResponder } from '../../src/contracts/ports/runtime/userResponder/userResponder.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import { PlanPresentTool } from '../../src/kernel/adapters/tool/plan/planPresentTool.ts';

/** 最小计划端口（只实现本工具用到的生命周期）。 */
class FakePlan implements PlanPort {
  public readonly name = 'fake-plan';
  public status: PlanStatus = 'drafting';

  public write(): void {
    this.status = 'drafting';
  }

  public present(): void {
    this.status = 'presented';
  }

  public decide(decision: 'approve' | 'reject'): void {
    this.status = decision === 'approve' ? 'approved' : 'rejected';
  }

  public get(): PlanState {
    return { steps: [], status: this.status };
  }
}

/** 永不回答的 responder：记录取消通道是否被调用。 */
class HangingResponder implements UserResponder {
  public readonly name = 'hanging';
  public cancelled = false;

  public ask(
    _questions: readonly AskQuestion[],
    _context?: { readonly sessionId?: string | undefined },
  ): Promise<readonly AskAnswer[]> {
    return new Promise<readonly AskAnswer[]>(() => undefined);
  }

  public cancelPending(_sessionId: string): boolean {
    this.cancelled = true;
    return true;
  }
}

const contextOf = (signal: AbortSignal): ToolContext => ({
  sessionId: 'sess-plan-cancel',
  workspaceRoot: process.cwd(),
  signal,
});

test('plan_present：等待审批时取消 ⇒ CancelledError 且清理挂起提问', async () => {
  const responder = new HangingResponder();
  const tool = new PlanPresentTool(
    new FakePlan(),
    responder,
    undefined,
    {} as EventFactoryPort,
  );
  const controller = new AbortController();
  controller.abort();

  const call: ToolCall = { id: 'c1', name: TOOL_NAMES.planPresent, arguments: {} };
  await assert.rejects(tool.handle(call, contextOf(controller.signal)), CancelledError);
  assert.equal(responder.cancelled, true, '取消时必须调用 responder.cancelPending');
});
