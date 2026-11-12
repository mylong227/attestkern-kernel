/**
 * 网页截图工具（P2-⑬ 的最后一环）：`browser_screenshot`。
 *
 * ## 为什么需要
 *
 * 在此之前，「看一眼自己做出来的页面」这件事在 OmniHarness 里是**做不到的**：
 * CDP 截图只存在于 `web/test/`，是测试脚本的能力，模型既不能调用、也看不到结果。
 * 于是「改完前端 → 确认页面没崩、样式没歪」这条闭环断在最后一米。
 *
 * ## 通道
 *
 * 与 `view_image` 同一条：图片走 {@link ToolResult.files} → 工具结果事件 →
 * 上下文组装器 → 作为尾部一条 user 消息注入模型（**不能**插在 tool 消息之间，
 * 那会破坏 `assistant(tool_calls)`↔`tool` 配对，OpenAI 兼容端点会回 HTTP 400）。
 * `output` 里只放元数据与落盘路径，避免把 base64 噪声灌进上下文。
 *
 * ## 归属
 *
 * 本工具**写文件**（PNG 落盘），故归 `file_write`：进 `MUTATING_TOOLS`、
 * **不**进 `planApproval` 只读白名单——plan 模式下应当被拦，这与其他写类工具一致。
 */
import { ErrorMessage } from '../../../util/errorMessage.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import type { FileAttachment } from '../../../../contracts/ports/model/model.ts';
/** 截图缩放端口（内联最小定义：媒体栈删除后由嵌入方按需注入，缺省不缩放）。 */
interface ImageResizerPort {
  resize(request: {
    readonly bytes: Uint8Array;
    readonly mediaType: string;
    readonly maxDimension: number;
    readonly maxBytes: number;
    readonly preferFormat: 'jpeg' | 'png';
  }): Promise<
    | {
        readonly resized: boolean;
        readonly mediaType: string;
        readonly bytes: Uint8Array;
        readonly width: number;
        readonly height: number;
      }
    | undefined
  >;
}
import type { ScreenshotRequest, ScreenshotResult } from '../../browser/browserSession.ts';
import { BrowserSession } from '../../browser/browserSession.ts';
import { PlaywrightBrowserSession } from '../../browser/playwrightBrowserSession.ts';
import { log } from '../../../util/logger.ts';
import { runtimeLimits } from '../../../util/runtimeLimits.ts';
import type { BrowserLimits } from '../../../../contracts/ports/config/runtimeLimits.ts';
import type { SsrfOptions } from '../../../../contracts/ports/security/ssrfOptions.ts';
import { BrowserAvailability } from '../../browser/browserAvailability.ts';
import type {
  BrowserAvailabilityInput,
  BrowserAvailabilityReport,
} from '../../browser/browserAvailability.ts';
import { WorkspaceGuard } from '../../../util/workspaceGuard.ts';
import { ToolWorkspaceRoot } from '../../../util/toolWorkspaceRoot.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/** 会话接缝：只暴露本工具要用的两个方法，便于测试注入假实现（不真起浏览器）。 */
export interface ScreenshotSession {
  /**
   * 打开页面并截图。
   *
   * @param request 截图请求。
   * @returns 截图结果。
   */
  screenshot(request: ScreenshotRequest): Promise<ScreenshotResult>;

  /**
   * 关闭会话。
   *
   * @returns 关闭完成。
   */
  close(): Promise<void>;
}

/** 会话工厂（每次工具实例只建一次）。 */
export type ScreenshotSessionFactory = () => ScreenshotSession;

/** 截图工具构造选项（2026-11-07 审计 P0：新增 ssrf 注入点）。 */
export interface BrowserScreenshotToolOptions {
  /** 会话工厂（缺省按引擎选择真实会话；测试注入假实现）。 */
  readonly factory?: ScreenshotSessionFactory | undefined;
  /** CDP 回退工厂（Playwright 主会话失败后的显式降级；缺省构造真实 CDP 会话）。 */
  readonly cdpSessionFactory?: ScreenshotSessionFactory | undefined;
  /** 图片缩放端口（缺省不缩放，交付原始 PNG）。 */
  readonly resizer?: ImageResizerPort | undefined;
  /** 浏览器限额（`limits.browser`；缺省取数据默认值）。 */
  readonly limits?: BrowserLimits | undefined;
  /** SSRF 策略（导航守卫注入点；缺省按 env + 内置默认档）。 */
  readonly ssrf?: SsrfOptions | undefined;
}

/**
 * 网页截图工具：打开 URL、截图、落盘、并把图片作为附件交给模型。
 */
export class BrowserScreenshotTool {
  /** 图片字节上限（5 MiB，与 `view_image` 一致）。 */
  public static readonly MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  /** 视口尺寸下界。 */
  public static readonly MIN_DIMENSION = 64;

  /** 视口尺寸上界。 */
  public static readonly MAX_DIMENSION = 4096;

  /** 默认视口宽。 */
  public static readonly DEFAULT_WIDTH = 1280;

  /** 默认视口高。 */
  public static readonly DEFAULT_HEIGHT = 800;

  /** 默认加载后额外等待毫秒数。 */
  public static readonly DEFAULT_WAIT_MS = 500;

  /** 额外等待的上界（防止模型申请一个把整轮拖死的等待）。 */
  public static readonly MAX_WAIT_MS = 20_000;

  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.browserScreenshot,
    description: ToolTexts.description(TOOL_NAMES.browserScreenshot),
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.browserScreenshot, 'url') },
        output_path: {
          type: 'string',
          description:
            ToolTexts.parameter(TOOL_NAMES.browserScreenshot, 'output_path'),
        },
        width: {
          type: 'number',
          description: ToolTexts.parameter(TOOL_NAMES.browserScreenshot, 'width', {
            min: String(BrowserScreenshotTool.MIN_DIMENSION),
            max: String(BrowserScreenshotTool.MAX_DIMENSION),
            default: String(BrowserScreenshotTool.DEFAULT_WIDTH),
          }),
        },
        height: {
          type: 'number',
          description: ToolTexts.parameter(TOOL_NAMES.browserScreenshot, 'height', {
            min: String(BrowserScreenshotTool.MIN_DIMENSION),
            max: String(BrowserScreenshotTool.MAX_DIMENSION),
            default: String(BrowserScreenshotTool.DEFAULT_HEIGHT),
          }),
        },
        full_page: {
          type: 'boolean',
          description: ToolTexts.parameter(TOOL_NAMES.browserScreenshot, 'full_page'),
        },
        wait_ms: {
          type: 'number',
          description: ToolTexts.parameter(TOOL_NAMES.browserScreenshot, 'wait_ms', {
            default: String(BrowserScreenshotTool.DEFAULT_WAIT_MS),
            max: String(BrowserScreenshotTool.MAX_WAIT_MS),
          }),
        },
      },
      required: ['url'],
    },
  };

  /** 懒建的浏览器会话（跨调用复用；同一工具实例只起一个浏览器）。 */
  private session: ScreenshotSession | undefined;

  /**
   * 空闲自动关闭定时器（见 {@link BrowserScreenshotTool.IDLE_CLOSE_MS}）。
   * 为 undefined 表示当前没有挂起的关闭计划。
   */
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * 空闲多久后自动关掉浏览器（毫秒；`defaults/limits.json` 的 `browser.idleCloseMs`，出厂 3 分钟）。
   *
   * 为什么需要：`close()` 原本只在**会话收尾**由组合根调用，而实际装配里没有任何调用点
   *（全仓 grep 只有它自己的定义）⇒ 一次截图之后 headless Chromium **常驻到进程退出**，
   * 每个用截图的工作区都留一个 150–300 MB 的渲染进程。改成「最后一次调用后空闲 3 分钟自动关」，
   * 既保留连续截图复用（不必每次重启浏览器），又不让内存无限挂着。
   */
  private static readonly IDLE_CLOSE_MS = runtimeLimits.defaults().browser.idleCloseMs;

  /**
   * 附件（送模型）长边上限：1600 px。
   *
   * 落盘的原图保持模型要求的 2400×1400；**送给模型的那份**只保留长边 1600——足够看清布局与
   * 形状，base64 体积却能降一个量级（2026-10-19 鹈鹕会话：7 张全尺寸截图在 45 次调用里被
   * 累计重传 82.4 MiB，是后期单次生成 247–314 秒的主因之一）。需要看细节时模型可对原图再
   * 用 `view_image` 放大。
   */
  private static readonly ATTACH_MAX_DIMENSION = 1600;

  /** 附件（送模型）单图字节上限：500 KiB（JPEG q85 下 1600×933 约 150–250 KiB）。 */
  private static readonly ATTACH_MAX_BYTES = 500 * 1024;

  /**
   * @param workspaceRoot 工作区根目录（落盘目标必须落在其内）。
   * @param options 会话工厂、缩放端口、浏览器限额与 SSRF 策略（全部可选）。
   */
  public constructor(
    private readonly workspaceRoot: string,
    options: BrowserScreenshotToolOptions = {},
  ) {
    this.limits = options.limits;
    this.resizer = options.resizer;
    this.factory =
      options.factory ??
      ((): ScreenshotSession =>
        BrowserScreenshotTool.defaultSession(options.limits, options.ssrf));
    this.cdpFactory =
      options.cdpSessionFactory ??
      ((): ScreenshotSession => BrowserScreenshotTool.cdpSession(options.limits, options.ssrf));
  }

  /**
   * 显式 CDP 会话（零依赖回退专用；与 `defaultSession` 的 cdp 分支同一构造口径）。
   * @param limits 浏览器限额。
   * @param ssrf SSRF 策略。
   * @returns CDP 截图会话。
   */
  private static cdpSession(limits?: BrowserLimits, ssrf?: SsrfOptions): ScreenshotSession {
    return new BrowserSession({
      ...(limits?.commandTimeoutMs !== undefined ? { timeoutMs: limits.commandTimeoutMs } : {}),
      ...(limits?.launchTimeoutMs !== undefined
        ? { launchTimeoutMs: limits.launchTimeoutMs }
        : {}),
      ...(limits?.loadTimeoutMs !== undefined ? { loadTimeoutMs: limits.loadTimeoutMs } : {}),
      ...(ssrf !== undefined ? { ssrf } : {}),
    });
  }

  /** 生效的浏览器限额（空闲关闭、加载/动作超时）。 */
  private readonly limits: BrowserLimits | undefined;

  /** 图片缩放端口（缺省不缩放，交付原始 PNG）。 */
  private readonly resizer: ImageResizerPort | undefined;

  /** 生效的会话工厂（注入优先；缺省按引擎选择真实会话）。 */
  private readonly factory: ScreenshotSessionFactory;
  /** CDP 回退会话工厂（2026-11-12 审计 P1：`factory()` 恒回当前引擎——Playwright 失败后
   * 再造一个 Playwright 是死代码；真回退必须显式降级到零依赖 CDP 会话）。 */
  private readonly cdpFactory: ScreenshotSessionFactory;

  /**
   * 默认引擎：Playwright（商用可靠性：actionability/自动等待），`OMNI_BROWSER_ENGINE=cdp` 可降级。
   * @param limits 浏览器限额（决定会话的加载/动作/CDP 超时）。
   * @param ssrf SSRF 策略（导航守卫注入点，2026-11-07 审计 P0）。
   * @returns 截图会话。
   */
  private static defaultSession(limits?: BrowserLimits, ssrf?: SsrfOptions): ScreenshotSession {
    if (process.env.OMNI_BROWSER_ENGINE === 'cdp') {
      return new BrowserSession({
        ...(limits?.commandTimeoutMs !== undefined ? { timeoutMs: limits.commandTimeoutMs } : {}),
        ...(limits?.launchTimeoutMs !== undefined
          ? { launchTimeoutMs: limits.launchTimeoutMs }
          : {}),
        ...(limits?.loadTimeoutMs !== undefined ? { loadTimeoutMs: limits.loadTimeoutMs } : {}),
        ...(ssrf !== undefined ? { ssrf } : {}),
      });
    }
    return new PlaywrightBrowserSession({
      ...(limits?.actionTimeoutMs !== undefined ? { actionTimeoutMs: limits.actionTimeoutMs } : {}),
      ...(limits?.loadTimeoutMs !== undefined ? { loadTimeoutMs: limits.loadTimeoutMs } : {}),
      ...(ssrf !== undefined ? { ssrf } : {}),
    });
  }

  /**
   * 执行 browser_screenshot（并维护空闲关闭定时器）。
   *
   * @param call 工具调用（实参含 url 及可选的落盘路径 / 视口 / 等待）。
   * @param context 工具上下文（其 workspaceRoot 优先——子智能体据此落到隔离工作树）。
   * @returns 成功时 `output` 为元数据、`files` 为 PNG 附件；参数非法或截图失败时 ok:false。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    this.disarmIdleClose();
    try {
      return await this.shoot(call, context);
    } finally {
      // 无论成功/失败都重新计时：失败也可能已经拉起过浏览器（`startSession` 失败会自动 close，
      // 但成功启动后请求参数出错仍会留下会话）。
      this.armIdleClose();
    }
  }

  /**
   * 关掉空闲的浏览器会话。
   *
   * @returns 关闭完成。
   */
  private armIdleClose(): void {
    this.disarmIdleClose();
    const timer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.close();
    }, this.limits?.idleCloseMs ?? BrowserScreenshotTool.IDLE_CLOSE_MS);
    // 不因这个定时器拖住进程退出（CLI 跑完就该退）。
    (timer as { unref?: () => void }).unref?.();
    this.idleTimer = timer;
  }

  /**
   * 取消空闲关闭计划（有新的截图请求进来时）。
   *
   * @returns 无返回值。
   */
  private disarmIdleClose(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  /**
   * 截图；Playwright 不可用/启动失败时回收会话并回退 CDP 再试一次（商用降级路径）。
   * @param request 截图请求。
   * @returns 截图结果或可读错误。
   */
  private async screenshotOrFallback(
    request: ScreenshotRequest,
  ): Promise<ScreenshotResult | { readonly error: string }> {
    try {
      return await this.requireSession().screenshot(request);
    } catch (error) {
      if (!(this.session instanceof PlaywrightBrowserSession)) {
        return { error: BrowserScreenshotTool.failure(error) };
      }
      await this.close();
      log.warn('browser.engine.fallback', {
        from: 'playwright',
        to: 'cdp',
        error: String(error),
      });
      // 2026-11-12 审计 P1（M52）：回退必须**真的换引擎**——旧实现 `this.factory()` 恒回
      // 当前引擎（Playwright 失败后再造一个 Playwright，同样方式失败），日志谎报
      // `to: 'cdp'`。显式 CDP 工厂（注入 ssrf/limits 同口径）才是可用的降级路径。
      this.session = this.cdpFactory();
      try {
        return await this.session.screenshot(request);
      } catch (fallbackError) {
        return { error: BrowserScreenshotTool.failure(fallbackError) };
      }
    }
  }

  /**
   * 真正的截图流程（`handle` 只负责定时器包装）。
   *
   * @param call 工具调用。
   * @param context 工具上下文。
   * @returns 工具结果。
   */
  private async shoot(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const url = String(call.arguments['url'] ?? '').trim();
    const schemeError = BrowserScreenshotTool.checkScheme(url);
    if (schemeError !== '') {
      return { callId: call.id, ok: false, error: schemeError };
    }
    const request: ScreenshotRequest = {
      url,
      width: BrowserScreenshotTool.clamp(
        call.arguments['width'],
        BrowserScreenshotTool.DEFAULT_WIDTH,
      ),
      height: BrowserScreenshotTool.clamp(
        call.arguments['height'],
        BrowserScreenshotTool.DEFAULT_HEIGHT,
      ),
      fullPage: call.arguments['full_page'] === true,
      waitMs: BrowserScreenshotTool.clamp(
        call.arguments['wait_ms'],
        BrowserScreenshotTool.DEFAULT_WAIT_MS,
        BrowserScreenshotTool.MAX_WAIT_MS,
      ),
    };
    const target = this.resolveOutputPath(
      call.arguments['output_path'],
      ToolWorkspaceRoot.of(this.workspaceRoot, context),
    );
    if ('error' in target) {
      return { callId: call.id, ok: false, error: target.error };
    }

    const captured = await this.screenshotOrFallback(request);
    if ('error' in captured) {
      return { callId: call.id, ok: false, error: captured.error };
    }
    const shot = captured;
    if (shot.png.byteLength > BrowserScreenshotTool.MAX_IMAGE_BYTES) {
      return {
        callId: call.id,
        ok: false,
        error:
          KernelTexts.get('browserScreenshotTool.shoot.error.1', { arg0: String(shot.png.byteLength), arg1: String(BrowserScreenshotTool.MAX_IMAGE_BYTES) }) +
          KernelTexts.get('browserScreenshotTool.shoot.error.2'),
      };
    }
    try {
      await mkdir(dirname(target.absolute), { recursive: true });
      await writeFile(target.absolute, shot.png);
    } catch (error) {
      return {
        callId: call.id,
        ok: false,
        error: KernelTexts.get('browserScreenshotTool.shoot.error.3', { arg0: String(BrowserScreenshotTool.detailOf(error)) }),
      };
    }
    const attachment = await this.attachmentOf(target.relative, shot);
    return {
      callId: call.id,
      ok: true,
      output: BrowserScreenshotTool.describe(target.relative, shot, attachment.note),
      files: [attachment.file],
    };
  }

  /**
   * 生成送入模型的附件（必要时缩放/转码；**落盘原图保持不变**）。
   *
   * 失败时 fail-open 到原图：缩放是成本优化，不该让「能看的截图」变成报错。
   *
   * @param relative 落盘相对路径（决定附件名）。
   * @param shot 截图结果（原始 PNG）。
   * @returns 附件 + 一句给模型的说明（是否压缩过、尺寸多少）。
   */
  private async attachmentOf(
    relative: string,
    shot: ScreenshotResult,
  ): Promise<{ readonly file: FileAttachment; readonly note: string }> {
    const name = relative.split(/[\\/]/).pop() ?? 'screenshot.png';
    const original: FileAttachment = {
      name,
      mediaType: 'image/png',
      data: shot.png.toString('base64'),
    };
    if (this.resizer === undefined) {
      return { file: original, note: '' };
    }
    const outcome = await this.resizer.resize({
      bytes: shot.png,
      mediaType: 'image/png',
      maxDimension: BrowserScreenshotTool.ATTACH_MAX_DIMENSION,
      maxBytes: BrowserScreenshotTool.ATTACH_MAX_BYTES,
      // 截图是 UI，不是照片；但 PNG 的 base64 太大，送模型这一份转 JPEG 换 5–8 倍体积下降。
      preferFormat: 'jpeg',
    });
    if (outcome === undefined || !outcome.resized) {
      return { file: original, note: '' };
    }
    const jpeg = outcome.mediaType === 'image/jpeg';
    const attachment: FileAttachment = {
      name: jpeg ? name.replace(/\.png$/u, '.jpg') : name,
      mediaType: outcome.mediaType,
      data: Buffer.from(outcome.bytes).toString('base64'),
    };
    return {
      file: attachment,
      note:
        KernelTexts.get('browserScreenshotTool.attachmentOf.note.1', { arg0: String(outcome.width), arg1: String(outcome.height) }) +
        KernelTexts.get('browserScreenshotTool.attachmentOf.note.2', { arg0: String(outcome.bytes.byteLength), arg1: String(shot.png.byteLength), arg2: String(relative) }) +
        KernelTexts.get('browserScreenshotTool.attachmentOf.note.3'),
    };
  }

  /**
   * 关闭浏览器（幂等）。由组合根在会话收尾时调用，避免留下常驻进程。
   *
   * @returns 关闭完成。
   */
  public async close(): Promise<void> {
    this.disarmIdleClose();
    const session = this.session;
    this.session = undefined;
    await session?.close();
  }

  /**
   * 探测本机截图能力（供组合根在注册前判定）。
   *
   * 为什么把探测做成**独立静态入口**：本工具依赖两件代码外的事实（装了 Chromium 系浏览器，
   * 或有一个可连的 CDP 端点）。二者都不成立时，注册它就等于给模型暴露一个必然失败的死工具，
   * 模型会反复重试；组合根可用本方法在注册前先问一句，并把 `reason` 转成可执行的提示。
   *
   * @param input 探测输入（可注入，便于测试脱离本机环境）。
   * @returns 可用性报告（含类别与可执行原因）。
   */
  public static async availability(
    input: BrowserAvailabilityInput = {},
  ): Promise<BrowserAvailabilityReport> {
    return await BrowserAvailability.probe(input);
  }

  /**
   * 懒建并返回会话。
   *
   * @returns 会话实例。
   */
  private requireSession(): ScreenshotSession {
    this.session ??= this.factory();
    return this.session;
  }

  /**
   * 解析落盘路径：缺省给时间戳文件；给了路径则必须落在工作区内。
   *
   * @param raw 模型给的 output_path（可为缺省）。
   * @param root 本次调用解析出的工作区根（运行时 ctx 优先，见 `ToolWorkspaceRoot`）。
   * @returns 绝对路径与相对路径；越界时为错误文案。
   */
  private resolveOutputPath(
    raw: unknown,
    root: string,
  ): { readonly absolute: string; readonly relative: string } | { readonly error: string } {
    const requested = typeof raw === 'string' ? raw.trim() : '';
    if (requested === '') {
      const name = `screenshots/${String(Date.now())}.png`;
      return {
        absolute: resolve(root, '.omniharness', name),
        relative: `.omniharness/${name}`,
      };
    }
    if (isAbsolute(requested)) {
      return { error: KernelTexts.get('browserScreenshotTool.resolveOutputPath.error.1', { arg0: String(requested) }) };
    }
    if (!new WorkspaceGuard(root).isInside(requested)) {
      return {
        error: KernelTexts.get('browserScreenshotTool.resolveOutputPath.error.2', { arg0: String(requested), arg1: String(root) }),
      };
    }
    const absolute = resolve(root, requested);
    return {
      absolute,
      relative: relative(root, absolute).replace(/\\/g, '/') || requested,
    };
  }

  /**
   * 校验地址协议。
   *
   * @param url 目标地址。
   * @returns 合法时为空串，否则为错误文案。
   */
  private static checkScheme(url: string): string {
    if (url === '') {
      return KernelTexts.get('browserScreenshotTool.checkScheme.result.1');
    }
    if (!/^(https?|data):/i.test(url)) {
      return KernelTexts.get('browserScreenshotTool.checkScheme.result.2', { arg0: String(url) });
    }
    return '';
  }

  /**
   * 把可选数值夹紧到区间内（缺失/非法回落默认；比 1ms 还小的值会被判为非法而不是被夹到边界）。
   *
   * @param raw 原始参数值。
   * @param fallback 默认值。
   * @param max 允许上界（默认按视口尺寸上界）。
   * @returns 夹紧后的整数。
   */
  private static clamp(
    raw: unknown,
    fallback: number,
    max: number = BrowserScreenshotTool.MAX_DIMENSION,
  ): number {
    if (raw === undefined || raw === null || raw === '') {
      return fallback;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) {
      return fallback;
    }
    return Math.min(Math.max(Math.round(value), BrowserScreenshotTool.MIN_DIMENSION), max);
  }

  /**
   * 组织元数据说明。
   *
   * @param relative 落盘相对路径。
   * @param shot 截图结果。
   * @param note 附件压缩说明（未压缩时为空串）。
   * @returns 可读说明。
   */
  private static describe(relative: string, shot: ScreenshotResult, note = ''): string {
    return (
      KernelTexts.get('browserScreenshotTool.describe.result.1', { arg0: String(shot.finalUrl), arg1: String(shot.width), arg2: String(shot.height), arg3: String(shot.png.byteLength) }) +
      KernelTexts.get('browserScreenshotTool.describe.result.2', { arg0: String(relative) }) +
      KernelTexts.get('browserScreenshotTool.describe.result.3') +
      note
    );
  }

  /**
   * 把失败原因转成对模型可行动的人话。
   *
   * 三类失败（未装浏览器 / CDP 端点连不上 / 超时）补救动作完全不同，故经
   * {@link BrowserAvailability.classifyError} 分类后各给一段可执行建议——只说「失败」
   * 会让模型盲目重试同一件必然失败的事。
   *
   * @param error 抛出的任意值。
   * @returns 错误文案（始终带「网页截图失败」前缀，便于上层归因）。
   */
  private static failure(error: unknown): string {
    const detail = BrowserScreenshotTool.detailOf(error);
    const kind = BrowserAvailability.classifyError(error);
    const label = BrowserScreenshotTool.labelOf(kind);
    if (label === '') {
      return KernelTexts.get('browserScreenshotTool.failure.result.1', { arg0: String(detail) });
    }
    return KernelTexts.get('browserScreenshotTool.failure.result.2', { arg0: String(label), arg1: String(detail), arg2: String(BrowserAvailability.advice(kind)) });
  }

  /**
   * 把失败类别翻译成简短标签（`unknown` 不贴标签，保持文案原样）。
   *
   * @param kind 失败类别。
   * @returns 中文标签；未知类别为空串。
   */
  private static labelOf(kind: ReturnType<typeof BrowserAvailability.classifyError>): string {
    switch (kind) {
      case 'chrome-missing':
        return KernelTexts.get('browserScreenshotTool.labelOf.result.1');
      case 'cdp-unreachable':
        return KernelTexts.get('browserScreenshotTool.labelOf.result.2');
      case 'cdp-timeout':
        return KernelTexts.get('browserScreenshotTool.labelOf.result.3');
      default:
        return '';
    }
  }

  /**
   * 提取错误消息文本。
   *
   * @param error 抛出的任意值。
   * @returns Error 取 message，其余 String()。
   */
  private static detailOf(error: unknown): string {
    return ErrorMessage.of(error);
  }
}
