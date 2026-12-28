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
  /** 进行中的重启（并发调用共享同一 Promise）。 */
  private restarting: Promise<void> | undefined;
  /** 是否已进入停机（effect 后不再重启）。 */
  private stopping = false;

  public constructor(
    private readonly restartPolicy: Required<RemotePluginRestartPolicy>,
    private readonly current: () => Pick<PluginWorkerSupervisor, 'stop' | 'start'> | undefined,
    private readonly registerTool: PluginWorkerToolRegistrar,
  ) {}

  public begin(): void {
    this.stopping = false;
    this.restartAttempts = 0;
  }

  public beginShutdown(): void {
    this.stopping = true;
  }

  /** 调用使用注册时的监督器，退避结束后重启必须重新确认当前监督器仍在。 */
  public async invoke(
    binding: { readonly supervisor: Pick<PluginWorkerSupervisor, 'state' | 'invoke'>; readonly tool: string },
    call: ToolCall,
    context: ToolContext,
  ): Promise<ToolResult> {
    const { supervisor, tool } = binding;
    try {
      if (supervisor.state !== 'ready') {
        await this.ensureRestarted();
      }
      let result = await supervisor.invoke(tool, call, context);
      if (!result.ok && supervisor.state !== 'ready') {
        await this.ensureRestarted();
        result = await supervisor.invoke(tool, call, context);
      }
      return result;
    } catch (error) {
      return {
        callId: call.id,
        ok: false,
        error: `WORKER_RESTART_FAILED: ${ErrorMessage.of(error)}`,
      };
    }
  }

  /**
   * 单飞重启：并发调用共享同一个重启 Promise。
   * @returns 重启完成。
   */
  private async ensureRestarted(): Promise<void> {
    if (this.stopping) {
      throw new AttestError(ErrorCode.CONFLICT, `插件正在停机，拒绝重启`);
    }
    if (this.restarting !== undefined) {
      return this.restarting;
    }
    this.restarting = this.restart().finally(() => {
      this.restarting = undefined;
    });
    return this.restarting;
  }

  /**
   * 指数退避后重建 Worker；成功激活归零连续失败计数。
   * @returns 重启完成。
   */
  private async restart(): Promise<void> {
    if (this.restartAttempts >= this.restartPolicy.maxAttempts) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED,
        `重启次数已达上限 ${String(this.restartPolicy.maxAttempts)}；插件进入隔离态，等待人工处理`,
      );
    }
    this.restartAttempts += 1;
    const delay = Math.min(
      this.restartPolicy.baseDelayMs * 2 ** (this.restartAttempts - 1),
      this.restartPolicy.maxDelayMs,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    const supervisor = this.current();
    if (supervisor === undefined) {
      throw new AttestError(ErrorCode.NOT_READY, `Worker 监督器未初始化`);
    }
    await supervisor.stop();
    await supervisor.start(this.registerTool);
    this.restartAttempts = 0;
  }
}
