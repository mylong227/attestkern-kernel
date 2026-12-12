/**
 * 网页抓取工具（P2-⑬）：`web_fetch`。
 *
 * 为什么需要：仓库原先只有 `web_search`（opt-in、依赖外部搜索实现），**没有直接取网页正文**
 * 的能力——模型读到一份文档链接却打不开。本工具补上这条腿。
 *
 * 设计取舍（与 `web_search` 的差别，也是它**可以默认注册**的理由）：
 * - `web_search` 必须注入外部搜索实现，未配置时必然失败 ⇒ 默认不注册（免得模型反复撞墙）；
 * - `web_fetch` 的默认实现**自带**（Node 内置 `fetch` + 本地 HTML→文本），无需任何密钥或外部服务，
 *   因此默认注册是安全的：失败是个案的（目标站不可达），不是系统性的。
 *
 * 安全与预算：
 * - 仅允许 `http:` / `https:`（拒绝 `file:` 等本地协议，避免被当作本地文件读取绕过 WorkspaceGuard）；
 * - 响应体**边读边计数**，超过 `max_bytes` 立即取消读取（不把整个大文件拉进内存）；
 * - `timeout_ms` 默认 30s 且有上限，避免挂在一个不回的服务器上；
 * - 非 HTML 内容（JSON / 纯文本）原样返回，不做转换。
 */
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { EgressPolicy, type EgressPolicyOptions } from '../../../security/egressPolicy.ts';
import { PinnedFetch } from '../../../security/pinnedFetch.ts';
import { ErrorMessage } from '../../../util/errorMessage.ts';
import { HtmlToText } from '../../../util/htmlToText.ts';
import { PdfTextExtractor } from '../../../util/pdfTextExtractor.ts';
import { runtimeLimits } from '../../../util/runtimeLimits.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import type { FetchedDocument } from "./webFetchTool/fetchedDocument.ts";
import type { WebFetchLimits } from "./webFetchTool/webFetchLimits.ts";

/** 单次抓取的响应体硬上限（字节）：安全常量，**不随部署变化**，故不进 `limits`。 */
const HARD_MAX_BYTES = 2_000_000;

/** 超时硬上限（毫秒）：安全常量，同上。 */
const MAX_TIMEOUT_MS = 300_000;
export type { FetchedDocument } from "./webFetchTool/fetchedDocument.ts";
export type { WebFetchToolOptions } from "./webFetchTool/webFetchToolOptions.ts";

import type { WebFetchToolOptions } from "./webFetchTool/webFetchToolOptions.ts";
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

/**
 * 网页抓取工具（默认注册；内置实现无第三方依赖、零密钥）。
 */
export class WebFetchTool {
  /** 重定向跳数上限（逐跳复检 DNS/egress，超限即拒绝）。 */
  private static readonly MAX_REDIRECT_HOPS = 3;

  /** 工具定义（构造期按生效限额生成，参数说明里的"默认值"必须与实际一致）。 */
  public readonly definition: ToolDefinition;
  /** 生效限额（构造期解析一次，全程只读）。 */
  private readonly limits: WebFetchLimits;

  /**
   * @param options 工具选项（可注入抓取实现 / 限额，便于离线单测）。
   */
  public constructor(private readonly options: WebFetchToolOptions = {}) {
    this.limits = options.limits ?? runtimeLimits.defaults().tools;
    this.definition = {
      name: TOOL_NAMES.webFetch,
      description: ToolTexts.description(TOOL_NAMES.webFetch),
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.webFetch, 'url') },
          max_bytes: {
            type: 'number',
            description: ToolTexts.parameter(TOOL_NAMES.webFetch, 'max_bytes', {
            default: String(this.limits.webFetchMaxBytes),
            max: String(HARD_MAX_BYTES),
          }),
          },
          timeout_ms: {
            type: 'number',
            description: ToolTexts.parameter(TOOL_NAMES.webFetch, 'timeout_ms', {
            default: String(this.limits.webFetchTimeoutMs),
            max: String(MAX_TIMEOUT_MS),
          }),
          },
        },
        required: ['url'],
      },
    };
  }

  /**
   * 执行抓取。
   *
   * @param call 工具调用（含 url，可选 max_bytes / timeout_ms）。
   * @param context 工具上下文：`signal` 与自身超时合并后传给 fetch（取消可中止网络读）。
   * @returns 成功时返回 `状态行 + 正文`；URL 非法 / 非 http(s) / 网络失败时返回 ok:false。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const url = String(call.arguments['url'] ?? '').trim();
    if (!WebFetchTool.isHttpUrl(url)) {
      return {
        callId: call.id,
        ok: false,
        error: `仅支持 http/https URL（收到: "${String(url)}"）`,
      };
    }
    const maxBytes = WebFetchTool.clamp(
      call.arguments['max_bytes'],
      this.limits.webFetchMaxBytes,
      HARD_MAX_BYTES,
    );
    const timeoutMs = WebFetchTool.clamp(
      call.arguments['timeout_ms'],
      this.limits.webFetchTimeoutMs,
      MAX_TIMEOUT_MS,
    );
    try {
      const fetched = await this.fetch(url, maxBytes, timeoutMs, context.signal);
      return { callId: call.id, ok: true, output: WebFetchTool.render(url, fetched) };
    } catch (error) {
      return {
        callId: call.id,
        ok: false,
        error: `抓取失败: ${String(ErrorMessage.of(error))}`,
      };
    }
  }

  /**
   * 取文档：优先用注入实现，否则用内置实现。
   *
   * @param url 目标地址。
   * @param maxBytes 响应体字节上限。
   * @param timeoutMs 超时毫秒数。
   * @returns 抓取结果。
   */
  /**
   * 出站校验选项：注入的 SSRF 选项原样透传；未注入时 undefined ⇒ EgressPolicy 走
   * env 判定 + 内置默认档（与 M23 之前逐字一致）。
   */
  private egressOptions(): EgressPolicyOptions {
    return this.options.ssrf === undefined ? {} : { ssrf: this.options.ssrf };
  }

  private fetch(url: string, maxBytes: number, timeoutMs: number, abort?: AbortSignal): Promise<FetchedDocument> {
    const verdict = EgressPolicy.check(url, this.egressOptions());
    if (verdict.blocked) {
      return Promise.reject(new Error(`egress 拦截: ${String(verdict.reason)}`));
    }
    const injected = this.options.fetchDocument;
    if (injected !== undefined && this.options.trustedTransport !== true) {
      return Promise.reject(new Error('自定义网页传输需要显式配置 trustedTransport'));
    }
    return injected !== undefined
      ? injected(url, maxBytes, timeoutMs)
      : this.fetchWithBuiltin(url, maxBytes, timeoutMs, abort);
  }

  /**
   * 内置抓取实现：Node 内置 `fetch` + 边读边限长。
   *
   * @param url 目标地址。
   * @param maxBytes 响应体字节上限。
   * @param timeoutMs 超时毫秒数。
   * @returns 抓取结果（body 已按上限截断并标记）。
   */
  private async fetchWithBuiltin(
    url: string,
    maxBytes: number,
    timeoutMs: number,
    abort?: AbortSignal,
  ): Promise<FetchedDocument> {
    let current = url;
    let response: Response | undefined;
    // 会话取消（Stop/看门狗）必须能中止网络读：自身超时与调用方 signal 任一触发即取消。
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = abort === undefined ? timeoutSignal : AbortSignal.any([timeoutSignal, abort]);
    for (let redirect = 0; redirect <= WebFetchTool.MAX_REDIRECT_HOPS; redirect += 1) {
      const verdict = await EgressPolicy.resolve(current, this.egressOptions());
      if (verdict.blocked) throw new AttestError(ErrorCode.EGRESS_BLOCKED, `egress 拦截: ${String(verdict.reason)}`);
      signal.throwIfAborted();
      response = await PinnedFetch.run(current, {
        headers: { accept: 'text/html,application/json,text/plain,*/*' },
        signal,
      }, verdict.addresses);
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || location === null) break;
      await response.body?.cancel();
      current = new URL(location, current).href;
      if (redirect === WebFetchTool.MAX_REDIRECT_HOPS) {
        throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `egress 拦截: 重定向超过 ${String(WebFetchTool.MAX_REDIRECT_HOPS)} 跳`);
      }
    }
    // 结构不可达：do/while 至少执行一轮并赋值 response（失败在循环内抛错）。
    /* v8 ignore next 1 */
    if (response === undefined) throw new AttestError(ErrorCode.EGRESS_BLOCKED, `egress 拦截: 无响应`);
    const contentType = response.headers.get('content-type') ?? '';
    const read = await WebFetchTool.readBounded(response, maxBytes);
    const lower = contentType.toLowerCase();
    let body: string;
    if (lower.includes('pdf')) {
      // ACT-03：PDF 文本尽力提取；扫描件/复杂编码提取为空时**如实说明**，不把空串当正文。
      const extracted = await PdfTextExtractor.extractAsync(read.buffer);
      body =
        extracted === ''
          ? `（PDF 文本提取为空：可能是扫描件/图片型 PDF，或使用了不支持的编码；请用浏览器打开查看）`
          : extracted;
    } else if (lower.includes('html')) {
      body = await HtmlToText.convertAsync(read.text);
    } else {
      body = read.text;
    }
    return {
      status: response.status,
      contentType,
      body,
      truncated: read.truncated,
      ...(lower.includes('pdf') ? { bytes: read.buffer } : {}),
    };
  }

  /**
   * 边读边计数地读取响应体（超限即取消读取）。
   *
   * @param response fetch 响应。
   * @param maxBytes 字节上限。
   * @returns 已读文本与「是否被截断」标记（无 body 时为空）。
   */
  private static async readBounded(
    response: Response,
    maxBytes: number,
  ): Promise<{ readonly text: string; readonly truncated: boolean; readonly buffer: Buffer }> {
    const body = response.body as ReadableStream<Uint8Array> | null;
    if (body === null) {
      return { text: '', truncated: false, buffer: Buffer.alloc(0) };
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    for (;;) {
      const step = await reader.read();
      if (step.done === true) {
        break;
      }
      if (step.value === undefined) {
        continue;
      }
      chunks.push(step.value);
      total += step.value.byteLength;
      if (total >= maxBytes) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
    return {
      text: Buffer.concat(chunks).toString('utf8').slice(0, maxBytes),
      truncated,
      buffer: Buffer.concat(chunks),
    };
  }

  /**
   * 组织返回文本（状态头 + 正文）。
   *
   * @param url 目标地址。
   * @param fetched 抓取结果。
   * @returns 可读文本。
   */
  private static render(url: string, fetched: FetchedDocument): string {
    const kind = fetched.contentType === '' ? `未知类型` : fetched.contentType;
    const cut = fetched.truncated ? `，已按上限截断` : '';
    const head = `[web_fetch] ${String(url)} → HTTP ${String(fetched.status)}（${String(kind)}，${String(fetched.body.length)} 字符${String(cut)}）`;
    return fetched.body === '' ? `${String(head)}\n（响应体为空）` : `${head}\n${fetched.body}`;
  }

  /**
   * 校验 URL 是否为 http(s)。
   *
   * @param url 待校验地址。
   * @returns 合法 http/https 时为 true。
   */
  private static isHttpUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /**
   * 把调用方给的上限钳制到 `[1, hardMax]`；**非正数与非有限值一律回落默认**。
   *
   * 为什么把 `<= 0` 也当非法：`timeout_ms: -5` 若按"下限 1"处理会变成 1ms 超时——
   * 表现为「抓取永远立刻失败」，极难归因（与 `ShellTool.effectiveTimeout` 的取舍一致）。
   *
   * @param requested 请求值（未知类型）。
   * @param fallback 默认值。
   * @param hardMax 硬上限。
   * @returns 生效值。
   */
  private static clamp(requested: unknown, fallback: number, hardMax: number): number {
    if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
      return fallback;
    }
    return Math.min(Math.floor(requested), hardMax);
  }
}
