import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { ApprovalSuspendPolicy } from '../approvalSuspendPolicy.ts';
import type { ToolCapflowDeps } from '../stepTypes/toolCapflowDeps.ts';
import { StepCancellation } from '../../../foundation/stepCancellation.ts';
import { ToolOutputLeak } from './toolOutputLeak.ts';

/** 一次调度的完成记录和未落盘输出。派生调用可以在整批提交之前读取早先的输出。 */
export class ToolBatch {
  public static readonly INHERITED_SOURCE_MAX_CHARS = 2_048;
  private static readonly MAX_OUTPUTS = 10;
  private readonly outputs: string[] = [];
  private readonly results = new Map<string, boolean>();
  public readonly context: ToolContext;

  public constructor(context: ToolContext, access: ToolCapflowDeps) {
    this.context = {
      ...StepCancellation.withSignal(context, access.signal),
      approvalSuspend: ApprovalSuspendPolicy.enabled(access),
      capflowSessionContext: () => ({
        recentOutputs: [
          ...ToolOutputLeak.recentOutputsOf(access.recorder.allEvents()),
          ...this.outputs,
        ].slice(-ToolBatch.MAX_OUTPUTS),
        ...(access.capflowInheritedTask !== undefined
          ? { inheritedSources: [access.capflowInheritedTask.slice(0, ToolBatch.INHERITED_SOURCE_MAX_CHARS)] }
          : {}),
      }),
    };
  }

  public get completed(): ReadonlyMap<string, boolean> { return this.results; }

  public complete(callId: string, ok: boolean): void {
    this.results.set(callId, ok);
  }

  public noteOutput(result: ToolResult): void {
    if (!result.ok || typeof result.output !== 'string' || result.output === '') return;
    this.outputs.push(result.output.slice(0, ToolBatch.INHERITED_SOURCE_MAX_CHARS));
    if (this.outputs.length > ToolBatch.MAX_OUTPUTS) this.outputs.shift();
  }
}
