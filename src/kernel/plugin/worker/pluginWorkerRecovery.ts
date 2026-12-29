import { setTimeout as delay } from 'node:timers/promises';
import { CancelledError } from '../../../foundation/cancelledError.ts';
import { StepCancellation } from '../../../foundation/stepCancellation.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import type { PluginWorkerSupervisor, PluginWorkerToolRegistrar } from './pluginWorkerSupervisor.ts';
import type { RemotePluginRestartPolicy } from './remotePlugin/remotePluginRestartPolicy.ts';

/** 同一插件的工具共享重启次数和正在进行的重启，停机后拒绝重启。 */
export class PluginWorkerRecovery {
  /** 已连续重启次数（成功激活后归零）。 */
  private restartAttempts = 0;
  /** 激活和重启只允许一份，停机等待它退出。 */
  private activating: Promise<void> | undefined;
  private lifecycle = new AbortController();

  public constructor(
    private readonly restartPolicy: Required<RemotePluginRestartPolicy>,
    private readonly current: () => PluginWorkerSupervisor | undefined,
    private readonly registerTool: PluginWorkerToolRegistrar,
  ) {}

  public begin(): void {
    this.lifecycle = new AbortController();
    this.restartAttempts = 0;
  }

  public start(supervisor: PluginWorkerSupervisor): Promise<void> {
    return this.track(this.activate(supervisor));
  }

  public async beginShutdown(): Promise<void> {
    this.lifecycle.abort();
    if (this.activating) await Promise.allSettled([this.activating]);
  }

  /** 只有投递前允许恢复。投递后丢失回执时，重发可能造成重复写入。 */
  public async invoke(
    binding: { readonly supervisor: Pick<PluginWorkerSupervisor, 'state' | 'invoke'>; readonly tool: string },
    call: ToolCall,
    context: ToolContext,
  ): Promise<ToolResult> {
    const { supervisor, tool } = binding;
    StepCancellation.throwIfCancelled(context.signal);
    try {
      const active = this.checkActive(supervisor);
      if (this.activating || supervisor.state !== 'ready') {
        const pending = this.activating ?? this.track(this.restart(active));
        await StepCancellation.wait(pending, context.signal);
        this.checkActive(supervisor);
      }
    } catch (error) {
      if (CancelledError.is(error)) throw error;
      return { callId: call.id, ok: false, error: `WORKER_RESTART_FAILED: ${ErrorMessage.of(error)}` };
    }
    StepCancellation.throwIfCancelled(context.signal);
    const result = await supervisor.invoke(tool, call, context);
    if (result.ok || supervisor.state === 'ready') return result;
    return { ...result, error: `WORKER_RESULT_UNKNOWN: 工具可能已执行，未自动重发。 ${result.error ?? ''}` };
  }

  private track(pending: Promise<void>): Promise<void> {
    this.activating = pending.finally(() => { this.activating = undefined; });
    return this.activating;
  }

  private checkActive(binding: Pick<PluginWorkerSupervisor, 'state' | 'invoke'>): PluginWorkerSupervisor {
    if (this.lifecycle.signal.aborted) {
      throw new AttestError(ErrorCode.CONFLICT, '插件正在停机，拒绝重启');
    }
    const supervisor = this.current();
    if (!supervisor) throw new AttestError(ErrorCode.NOT_READY, 'Worker 监督器未初始化');
    if (binding !== supervisor) throw new AttestError(ErrorCode.CONFLICT, '插件工具已失效');
    return supervisor;
  }

  private async activate(supervisor: PluginWorkerSupervisor): Promise<void> {
    const { signal } = this.lifecycle;
    await supervisor.start((registration) => {
      if (!signal.aborted) this.registerTool(registration);
    });
    this.checkActive(supervisor);
    this.restartAttempts = 0;
  }

  /**
   * 指数退避后重建 Worker；成功激活归零连续失败计数。
   * @returns 重启完成。
   */
  private async restart(supervisor: PluginWorkerSupervisor): Promise<void> {
    if (this.restartAttempts >= this.restartPolicy.maxAttempts) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED,
        `重启次数已达上限 ${String(this.restartPolicy.maxAttempts)}；插件进入隔离态，等待人工处理`,
      );
    }
    this.restartAttempts += 1;
    const backoff = Math.min(
      this.restartPolicy.baseDelayMs * 2 ** (this.restartAttempts - 1),
      this.restartPolicy.maxDelayMs,
    );
    await delay(backoff, undefined, { signal: this.lifecycle.signal });
    this.checkActive(supervisor);
    await supervisor.stop();
    this.checkActive(supervisor);
    await this.activate(supervisor);
  }
}
