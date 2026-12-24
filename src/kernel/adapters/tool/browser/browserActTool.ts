import type { BrowserActionKind } from '../../../../contracts/ports/tool/browserAction/browserActionKind.ts';
import type { BrowserActionPort } from '../../../../contracts/ports/tool/browserAction/browserActionPort.ts';
import type { BrowserActionRequest } from '../../../../contracts/ports/tool/browserAction/browserActionRequest.ts';
import type { BrowserActionResult } from '../../../../contracts/ports/tool/browserAction/browserActionResult.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ENV } from '../../../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../../config/api/adapterEnvironment.ts';
import { BrowserNavigationGuard } from '../../browser/browserNavigationGuard.ts';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { log } from '../../../util/api/logging.ts';
import { runtimeLimits } from '../../../util/api/limits.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import type { BrowserSession } from '../../browser/browserSession.ts';
import { BrowserAbort } from '../../browser/browserAbort.ts';
import { BrowserActionTimeout } from "./browserActTool/browserActionTimeout.ts";
import type { BrowserActToolOptions } from "./browserActTool/browserActToolOptions.ts";

/** 缺省空闲关闭毫秒数（`defaults/limits.json` 的 `browser.idleCloseMs`）。 */
const DEFAULT_IDLE_CLOSE_MS = runtimeLimits.defaults().browser.idleCloseMs;
export type { BrowserActToolOptions } from "./browserActTool/browserActToolOptions.ts";

/**
 * `browser_act` 工具（ACT-01）：把“看一眼”升级为“点一下/输一段/等条件/读 ARIA”。
 *
 * 安全口径：动作可能改变外部系统状态（点击提交、输入表单）⇒ 进入写类工具集，
 * plan 模式与 RBAC viewer 会被拦截；`aria_snapshot`/`console`/`network` 是只读，
 * 但本工具整体按写类处理（宁可多一次审批，也不让未审批的点击穿透）。
 */
export class BrowserActTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.browserAct,
    description: ToolTexts.description(TOOL_NAMES.browserAct),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'goto',
            'click',
            'type',
            'press',
            'scroll',
            'wait_for',
            'aria_snapshot',
            'console',
            'network',
          ],
          description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'action'),
        },
        url: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'url') },
        selector: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'selector') },
        text: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'text') },
        key: {
          type: 'string',
          description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'key'),
        },
        dx: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'dx') },
        dy: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'dy') },
        timeout_ms: {
          type: 'number',
          description: ToolTexts.parameter(TOOL_NAMES.browserAct, 'timeout_ms'),
        },
      },
      required: ['action'],
    },
  };

  /** 自建的浏览器执行体（close 用）。 */
  private owned: (BrowserActionPort & { close(): Promise<void> }) | undefined;
  /** CDP 回退执行体（Playwright 不可用/启动失败时懒建）。 */
  private cdp: BrowserSession | undefined;
  private readonly navigation: BrowserNavigationGuard;
  /** 是否已切到 CDP 回退（后续动作直接走 CDP，避免每次先撞一次 Playwright 失败）。 */
  private usingCdp: boolean;
  /** 空闲关闭定时器。 */
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** 是否已关闭。 */
  private closed = false;

  /**
   * @param options 注入执行体与空闲关闭时间。
   */
  public constructor(private readonly options: BrowserActToolOptions = {}) {
    this.navigation = new BrowserNavigationGuard(options);
    this.usingCdp = options.session === undefined && adapterEnvironment.raw(ENV.browserEngine) === 'cdp';
  }

  /**
   * 执行动作。
   * @param call 工具调用。
   * @param _context 工具上下文（本工具不读工作区）。
   * @returns 工具结果。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    // R4/p20-6：已取消就不再启动动作（取消不是工具失败，原样上抛交上层收尾）。
    context.signal?.throwIfAborted();
    const action = String(call.arguments['action'] ?? '');
    if (!BrowserActTool.isKind(action)) {
      return { callId: call.id, ok: false, error: `未知 browser_act 动作：${String(action)}` };
    }
    // R4/p20-6：`timeout_ms` 夹紧到 limits 区间（模型给 1 小时/0 都不得让单次动作无界等待）。
    const timeoutMs = BrowserActionTimeout.clamp(
      call.arguments['timeout_ms'],
      BrowserActionTimeout.ceilingOf(action, this.options.limits),
    );
    const request: BrowserActionRequest = {
      kind: action,
      ...(typeof call.arguments['url'] === 'string' ? { url: call.arguments['url'] } : {}),
      ...(typeof call.arguments['selector'] === 'string'
        ? { selector: call.arguments['selector'] }
        : {}),
      ...(typeof call.arguments['text'] === 'string' ? { text: call.arguments['text'] } : {}),
      ...(typeof call.arguments['key'] === 'string' ? { key: call.arguments['key'] } : {}),
      ...(typeof call.arguments['dx'] === 'number' ? { dx: call.arguments['dx'] } : {}),
      ...(typeof call.arguments['dy'] === 'number' ? { dy: call.arguments['dy'] } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      // R4/p20-6：会话取消信号随请求下传（引擎据此中止在飞动作，而不是等满超时）。
      ...(context.signal !== undefined ? { signal: context.signal } : {}),
    };
    try {
      const result = await this.run(request);
      this.touchIdle();
      return result.ok
        ? { callId: call.id, ok: true, output: result.output }
        : { callId: call.id, ok: false, error: result.output };
    } catch (error) {
      // 取消不是失败：不得转成 ok:false（那会把「用户停止」伪装成工具出错）。
      BrowserAbort.rethrowIfCancellation(error);
      this.touchIdle();
      return {
        callId: call.id,
        ok: false,
        error: ErrorMessage.of(error),
      };
    }
  }

  /**
   * 关闭自建浏览器（幂等）。工具实例被回收时由进程退出兜底；这里提供显式入口。
   * @returns 关闭完成。
   */
  public async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    try {
      await this.owned?.close();
      await this.cdp?.close();
    } finally {
      // 空闲关闭后允许后续动作按需重新创建会话。
      this.owned = undefined;
      this.cdp = undefined;
      this.closed = false;
    }
  }

  /**
   * 执行动作（Playwright 为主；启动失败自动回退 CDP）。
   * @param request 动作请求。
   * @returns 动作结果。
   */
  private async run(request: BrowserActionRequest): Promise<BrowserActionResult> {
    if (this.options.session !== undefined) return this.options.session.act(request);
    if (this.usingCdp) return this.runCdp(request);
    try {
      const port = await this.actionPort();
      request.signal?.throwIfAborted();
      return await port.act(request);
    } catch (error) {
      BrowserAbort.rethrowIfCancellation(error);
      request.signal?.throwIfAborted();
      // Playwright 启动失败：`ensurePage` 抛错（缺 optional 依赖/缺 Chrome/启动崩溃）。
      // 动作级失败在 `PlaywrightBrowserSession.act` 内已转成 ok:false，不会走到这里。
      log.warn('browser.engine.fallback', {
        from: 'playwright',
        to: 'cdp',
        error: ErrorMessage.of(error),
      });
      this.usingCdp = true;
      await this.owned?.close();
      this.owned = undefined;
      return this.runCdp(request);
    }
  }

  private async runCdp(request: BrowserActionRequest): Promise<BrowserActionResult> {
    if (this.cdp === undefined) {
      this.cdp = this.options.cdpFactory?.();
    }
    if (this.cdp === undefined) {
      const { BrowserSession } = await import('../../browser/browserSession.ts');
      const limits = this.options.limits;
      this.cdp ??= new BrowserSession({
        ...(limits?.commandTimeoutMs !== undefined ? { timeoutMs: limits.commandTimeoutMs } : {}),
        ...(limits?.launchTimeoutMs !== undefined
          ? { launchTimeoutMs: limits.launchTimeoutMs }
          : {}),
        ...(limits?.loadTimeoutMs !== undefined ? { loadTimeoutMs: limits.loadTimeoutMs } : {}),
      }, this.navigation);
    }
    request.signal?.throwIfAborted();
    return this.cdp.act(request);
  }

  /**
   * 取执行体：注入优先；否则懒建 Playwright 引擎（复用本机 Chrome）。
   * @returns 动作端口。
   */
  private async actionPort(): Promise<BrowserActionPort> {
    if (this.owned === undefined) {
      this.owned = this.options.playwrightFactory?.();
    }
    if (this.owned === undefined) {
      const { PlaywrightBrowserSession } = await import('../../browser/playwrightBrowserSession.ts');
      const limits = this.options.limits;
      this.owned ??= new PlaywrightBrowserSession({
        ...(this.options.browserExecutablePath !== undefined
          ? { executablePath: this.options.browserExecutablePath }
          : {}),
        ...(limits?.actionTimeoutMs !== undefined
          ? { actionTimeoutMs: limits.actionTimeoutMs }
          : {}),
        ...(limits?.loadTimeoutMs !== undefined ? { loadTimeoutMs: limits.loadTimeoutMs } : {}),
        ...(this.options.chromiumSandbox !== undefined ? { chromiumSandbox: this.options.chromiumSandbox } : {}),
      }, this.navigation);
    }
    return this.owned;
  }

  /**
   * 重置空闲关闭计时器。
   * @returns 无返回值。
   */
  private touchIdle(): void {
    if (this.options.session !== undefined) return;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(
      () => {
        void this.close().catch((error: unknown) => {
          log.warn('browser.idle.close_failed', {
            error: ErrorMessage.of(error),
          });
        });
      },
      this.options.idleCloseMs ?? this.options.limits?.idleCloseMs ?? DEFAULT_IDLE_CLOSE_MS,
    );
    this.idleTimer.unref?.();
  }

  /**
   * 动作名是否合法。
   * @param value 原始值。
   * @returns 合法动作时为 true。
   */
  private static isKind(value: string): value is BrowserActionKind {
    return (
      value === 'goto' ||
      value === 'click' ||
      value === 'type' ||
      value === 'press' ||
      value === 'scroll' ||
      value === 'wait_for' ||
      value === 'aria_snapshot' ||
      value === 'console' ||
      value === 'network'
    );
  }
}
