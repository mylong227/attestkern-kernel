import { TeeEventPort } from './attestKernelEventPorts/teeEventPort.ts';
import { ReceiptObservingEventPort } from './attestKernelEventPorts/receiptObservingEventPort.ts';
import type { AttestKernelCloseOptions } from './attestKernelTypes/attestKernelCloseOptions.ts';
import { StepCancellation } from '../../foundation/stepCancellation.ts';
import type { AttestKernelParts } from './attestKernelTypes/attestKernelParts.ts';
import { log } from '../util/logger.ts';
import type { A2aHost } from '../composition/a2aHost.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 内核出口按固定次序关闭。保留首次关闭的策略、完成信号与逐项确认结果。 */
export class KernelShutdown {
  private closed: Promise<void> | undefined;
  private certificateFailed = false;

  public noteCertificate(verified: boolean): void {
    this.certificateFailed = !verified || (this.parts.requireAudit === true && this.certificateFailed);
  }
  private routines: { stop(): Promise<void> } | undefined;
  private shutdownState: 'open' | 'closing' | 'complete' | 'partial' = 'open';
  private readonly shutdownSteps: Partial<Record<
    'drain' | 'routines' | 'a2a' | 'mcp' | 'mcp_serve' | 'plugins' | 'lsp' | 'receipts' | 'events' | 'workbench' | 'storage',
    'complete' | 'failed' | 'timeout' | 'unconfirmed' | 'not-configured'
  >> = {};

  public constructor(
    private readonly parts: Pick<AttestKernelParts, 'agent' | 'events' | 'workbench' | 'mcp' | 'mcpServe'
      | 'config' | 'runtime' | 'receipts' | 'closeStorage' | 'requireAudit'>,
    private readonly a2aHost: A2aHost,
    private readonly active: {
      readonly checks: ReadonlyMap<string, AbortController>;
      readonly certificates: () => number;
    },
  ) {}

  public attachRoutines(scheduler: { stop(): Promise<void> }): void {
    this.assertOpen();
    if (this.routines) throw new AttestError(ErrorCode.CONFLICT, '当前内核已有定时任务调度器');
    this.routines = scheduler;
  }

  /** 分出口报告关闭结果。仅关闭结束且持久化签名回执已确认时，才能声明审计出口已收口。 */
  public shutdownReport() {
    const auditConfirmed = !this.certificateFailed && this.shutdownState === 'complete' && this.shutdownSteps.receipts === 'complete'
      && this.parts.receipts?.signed === true && this.parts.receipts.persisted && this.parts.receipts.certificates;
    return { state: this.shutdownState, auditConfirmed, steps: { ...this.shutdownSteps } };
  }

  /** 首次调用确定关闭策略。后续调用返回同一个 Promise，强制审计的宿主还需核对本轮签证。 */
  public close(options: AttestKernelCloseOptions = {}): Promise<void> {
    if (this.closed) return this.closed;
    const { timeoutMs = KernelShutdown.DRAIN_TIMEOUT_MS_DEFAULT, drainTimeoutMs } = options;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647
      || (drainTimeoutMs !== undefined && !Number.isFinite(drainTimeoutMs))
      || (options.requireAudit !== undefined && typeof options.requireAudit !== 'boolean')) {
      return Promise.reject(new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的关闭策略'));
    }
    this.shutdownState = 'closing';
    const policy = { ...options, timeoutMs };
    this.closed = Promise.resolve().then(() => this.closeOnce(policy));
    for (const controller of this.active.checks.values()) controller.abort();
    return this.closed;
  }

  /** drain 有界等待缺省上限（毫秒）：挂死回合的兜底是工具看门狗，close 不做第二套长等待。 */
  private static readonly DRAIN_TIMEOUT_MS_DEFAULT = 10_000;

  /** drain 轮询间隔（毫秒）：取消收尾是异步协作式，轮询 runningSessionIds 清空即可。 */
  private static readonly DRAIN_POLL_MS = 50;

  /**
   * drain：等在跑回合收尾（有界，M116）。cancel 信号到回合真正收尾之间有一段异步松绑期，
   * 此前的 close 在松绑完成前就 flush/关出口，尾部持久化会被截断。
   * review-r20 P2-4：双表轮询——running 之外还要等 reserve→open 的加载窗口
   * （含 hydrate await，agentSessionRuntime.reservedIds），否则并发 runTask 的存档
   * 加载期回合会在 flush 之后才落尾。
   * @param timeoutMs 等待上限（毫秒，负值按 0 处理）；超时落 warn 并继续收口（不无限等）。
   * @returns 全部在跑/预留会话已收尾（或超时放弃）。
   */
  private async drainRunningTurns(timeoutMs: number, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    const inFlight = (): number => this.parts.agent.runningSessionIds().length + this.parts.agent.reservedSessionIds().length
      + this.active.checks.size + this.active.certificates();
    while (!signal.aborted && inFlight() > 0) {
      if (Date.now() >= deadline) {
        this.shutdownSteps.drain = 'timeout';
        log.warn('embed.close.drain_timeout', { sessions: inFlight() });
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, KernelShutdown.DRAIN_POLL_MS));
    }
  }

  /** closed 后拒绝新回合（M116）：报错点名「内核已关闭」与重建出口，不落半初始化回合。 */
  public assertOpen(): void {
    if (this.closed !== undefined) {
      throw new AttestError(ErrorCode.NOT_READY, `内核已关闭（close 已调用）——不能再发起 runTask/resume/fork；请重建内核实例（AttestKernel.create）`);
    }
  }

  private async closeOnce(options: AttestKernelCloseOptions & { readonly timeoutMs: number }): Promise<void> {
    const failures: unknown[] = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    const step = async (
      name: keyof typeof this.shutdownSteps, action: (() => void | Promise<void>) | undefined,
    ): Promise<void> => {
      if (!action) {
        this.shutdownSteps[name] = 'not-configured';
        return;
      }
      if (controller.signal.aborted) {
        // 总时限只限制等待。未启动的出口仍须收到一次清理调用，迟到结果不能改写报告。
        this.shutdownSteps[name] = 'unconfirmed';
        void Promise.resolve().then(action).catch((error: unknown) => {
          log.warn('embed.close.late_failure', { name, code: error instanceof AttestError ? error.code : ErrorCode.INTERNAL_ERROR });
        });
        return;
      }
      try {
        await StepCancellation.wait(Promise.resolve(action()), controller.signal);
        this.shutdownSteps[name] ??= 'complete';
      } catch (error) {
        this.shutdownSteps[name] = controller.signal.aborted ? 'timeout' : 'failed';
        const code = controller.signal.aborted ? ErrorCode.TIMEOUT
          : error instanceof AttestError ? error.code : ErrorCode.INTERNAL_ERROR;
        failures.push(new AttestError(code, `关闭步骤失败：${name}`, { cause: error }));
        log.warn('embed.close.step_failed', { name, state: this.shutdownSteps[name], code });
      }
    };
    try {
      // 先停止输入并等待在途任务，随后按原次序释放。超时只意味着无法确认，不重发副作用。
      await Promise.all([
        step('routines', this.routines?.stop.bind(this.routines)),
        step('drain', async () => {
          this.parts.agent.cancelCurrentRun('shutdown');
          const drain = options.drainTimeoutMs ?? KernelShutdown.DRAIN_TIMEOUT_MS_DEFAULT;
          await this.drainRunningTurns(Math.min(options.timeoutMs, drain), controller.signal);
        }),
        step('a2a', () => this.a2aHost.close()),
      ]);
      await step('mcp', this.parts.mcp && (() => this.parts.mcp!.bridge.close()));
      await step('mcp_serve', this.parts.mcpServe && (() => this.parts.mcpServe!.server.close()));
      await step('plugins', this.parts.config.pluginStack?.disposeAll.bind(this.parts.config.pluginStack));
      await step('lsp', this.parts.runtime.dispose?.bind(this.parts.runtime));
      await step('receipts', this.parts.receipts?.flush.bind(this.parts.receipts));
      const events = this.parts.events;
      await step('events', events instanceof TeeEventPort || events instanceof ReceiptObservingEventPort
        ? () => events.flush(true) : events.flush?.bind(events));
      await step('workbench', this.parts.workbench && (() => this.parts.workbench!.server.close()));
      if (this.parts.closeStorage) await step('storage', this.parts.closeStorage);
    } finally {
      clearTimeout(timer);
      this.shutdownState = Object.values(this.shutdownSteps).every(item => item === 'complete' || item === 'not-configured')
        ? 'complete' : 'partial';
    }
    if (this.parts.closeStorage && this.shutdownSteps.storage !== 'complete') {
      throw new AttestError(ErrorCode.NOT_READY, '未能确认会话存储关闭', { cause: new AggregateError(failures) });
    }
    if ((options.requireAudit || this.parts.requireAudit) && !this.shutdownReport().auditConfirmed) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, '强制审计收口尚未确认，请核对原会话', {
        cause: new AggregateError(failures),
      });
    }
  }
}
