
import { KernelTexts } from '../../util/kernelTexts.ts';/** 观测保留条数上限。 */
const MAX_OBSERVATIONS = 80;

/** 单条观测的字符上限（页面脚本可 `console.log(200MB 字符串)`，条数有界不等于内存有界）。 */
const MAX_OBSERVATION_CHARS = 2_000;

/**
 * 有界 console / 失败网络观测（2026-10-21 从 `BrowserSession` 拆出）。
 *
 * 由 `BrowserSession` 订阅 CDP 事件写入，`CdpBrowserActions` 读取并渲染给模型。
 */
export class BrowserObservations {
  /** 本页 console 输出（有界）。 */
  private readonly consoleLines: string[] = [];
  /** 本页失败网络请求（有界）。 */
  private readonly networkFailures: string[] = [];

  /**
   * 记录一条 console 事件。
   * @param params CDP `Runtime.consoleAPICalled` 参数。
   * @returns 无返回值。
   */
  public console(params: unknown): void {
    const payload = params as {
      type?: unknown;
      args?: readonly { value?: unknown; description?: unknown }[];
    };
    const type = typeof payload.type === 'string' ? payload.type : 'log';
    const text = (payload.args ?? [])
      .map((arg) =>
        typeof arg.value === 'string'
          ? arg.value
          : typeof arg.description === 'string'
            ? arg.description
            : '',
      )
      .filter((part) => part !== '')
      .join(' ');
    BrowserObservations.pushBounded(this.consoleLines, `[${type}] ${text}`);
  }

  /**
   * 记录一条失败网络请求。
   * @param params CDP `Network.loadingFailed` 参数。
   * @returns 无返回值。
   */
  public networkFailure(params: unknown): void {
    const payload = params as { errorText?: unknown; blockedReason?: unknown };
    const reason =
      typeof payload.errorText === 'string'
        ? payload.errorText
        : typeof payload.blockedReason === 'string'
          ? payload.blockedReason
          : 'unknown';
    BrowserObservations.pushBounded(this.networkFailures, KernelTexts.get('browserObservations.networkFailure.text.1', { arg0: String(reason) }));
  }

  /**
   * 记录一条 HTTP 错误响应（>=400）。
   * @param params CDP `Network.responseReceived` 参数。
   * @returns 无返回值。
   */
  public networkStatus(params: unknown): void {
    const payload = params as { response?: { status?: unknown; url?: unknown } };
    const status = typeof payload.response?.status === 'number' ? payload.response.status : 0;
    if (status < 400) return;
    const url = typeof payload.response?.url === 'string' ? payload.response.url : '';
    BrowserObservations.pushBounded(this.networkFailures, `${String(status)} ${url}`);
  }

  /**
   * 渲染 console 文本。
   * @returns 最近 console 行；无输出时为占位文本。
   */
  public consoleOutput(): string {
    return this.consoleLines.join('\n') || KernelTexts.get('browserObservations.consoleOutput.result.1');
  }

  /**
   * 渲染失败网络文本。
   * @returns 最近失败请求；无失败时为占位文本。
   */
  public networkOutput(): string {
    return this.networkFailures.join('\n') || KernelTexts.get('browserObservations.networkOutput.result.1');
  }

  /**
   * 有界 push。
   * @param list 目标数组。
   * @param line 新行。
   * @returns 无返回值。
   */
  private static pushBounded(list: string[], line: string): void {
    const bounded =
      line.length > MAX_OBSERVATION_CHARS
        ? `${line.slice(0, MAX_OBSERVATION_CHARS)}${KernelTexts.get('browserObservations.pushBounded.text.1')}`
        : line;
    list.push(bounded);
    if (list.length > MAX_OBSERVATIONS) list.shift();
  }
}
