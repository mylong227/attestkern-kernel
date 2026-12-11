import { type IncomingMessage, type ServerResponse } from 'node:http';
import { ErrorMessage } from '../../kernel/protocolsSupport.ts';
import { McpHttpBodyError } from "./mcpHttpServer/mcpHttpBodyError.ts";
import type { ParsedHttpBody } from "./mcpHttpServer/parsedHttpBody.ts";
import { McpHttp } from './mcpHttpSupport/mcpHttp.ts';
import type { NormalizedHttpConfig } from './mcpHttpSupport/normalizedHttpConfig.ts';

export class McpHttpBodyReader {
  public constructor(
    private readonly config: NormalizedHttpConfig,
    private readonly respondError: (response: ServerResponse, status: number, code: number, message: string, data?: unknown) => void,
  ) {}
public preflightMedia(request: IncomingMessage, response: ServerResponse): boolean {
    if (!McpHttp.isJsonContentType(McpHttp.headerText(request, 'content-type'))) {
      this.respondError(
        response,
        415,
        McpHttpBodyReader.ERROR_INVALID_REQUEST,
        `Content-Type 必须是 application/json`,
      );
      return false;
    }
    const accept = McpHttp.headerText(request, 'accept');
    if (
      !McpHttp.acceptsMediaType(accept, 'application/json') &&
      !McpHttp.acceptsMediaType(accept, 'text/event-stream')
    ) {
      this.respondError(
        response,
        406,
        McpHttpBodyReader.ERROR_INVALID_REQUEST,
        `Accept 必须允许 application/json 或 text/event-stream`,
      );
      return false;
    }
    const declared = Number(McpHttp.headerText(request, 'content-length'));
    if (Number.isFinite(declared) && declared > this.config.bodyLimitBytes) {
      request.resume();
      this.respondError(
        response,
        413,
        McpHttpBodyReader.ERROR_INVALID_REQUEST,
        `请求体超过 ${String(this.config.bodyLimitBytes)} 字节上限`,
      );
      return false;
    }
    return true;
  }

public async readJsonBody(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<ParsedHttpBody | undefined> {
    let raw: string;
    try {
      raw = await this.readBody(request);
    } catch (error) {
      // 结构不可达：`readBody` 的四个 settle 点（超时/超限/error/aborted）都包装成
      // `McpHttpBodyError`，非该类型的抛出值只用于 `unknown` 的类型收窄。
      /* v8 ignore next 2 */
      const failure =
        error instanceof McpHttpBodyError ? error : new McpHttpBodyError(ErrorMessage.of(error), 400);
      this.respondError(response, failure.status, McpHttpBodyReader.ERROR_INVALID_REQUEST, failure.message);
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      this.respondError(response, 400, McpHttpBodyReader.ERROR_PARSE, `无法解析 JSON 请求体`);
      return undefined;
    }
    const messages = McpHttp.normalizeHttpMessages(parsed);
    if (messages === undefined) {
      this.respondError(
        response,
        400,
        McpHttpBodyReader.ERROR_INVALID_REQUEST,
        `请求体必须是合法的 JSON-RPC 请求、通知或非空批量数组`,
      );
      return undefined;
    }
    const batch = Array.isArray(parsed);
    if (batch && messages.some((message) => McpHttp.isListenRequest(message))) {
      this.respondError(
        response,
        400,
        McpHttpBodyReader.ERROR_INVALID_REQUEST,
        `subscriptions/listen 必须是单独请求，不能放进批量数组`,
      );
      return undefined;
    }
    return { messages, batch };
  }

private readBody(request: IncomingMessage): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const timer = setTimeout(() => {
        settle(() =>
          reject(
            new McpHttpBodyError(`读取请求体超时（${String(this.config.readTimeoutMs)} ms）`, McpHttpBodyReader.HTTP_TIMEOUT),
          ),
        );
      }, this.config.readTimeoutMs);
      timer.unref();
      const cleanup = (): void => {
        clearTimeout(timer);
        request.off('data', onData);
        request.off('end', onEnd);
        request.off('error', onError);
        request.off('aborted', onAborted);
      };
      const settle = (action: () => void): void => {
        // 竞态兜底：`settle` 的四个调用点都在同一个事件循环 tick 内串行执行，首次调用即
        // `cleanup()` 摘掉全部监听器（含超时 timer），二次进入没有可达路径。
        /* v8 ignore next 1 */
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      const onData = (chunk: Buffer): void => {
        size += chunk.length;
        if (size > this.config.bodyLimitBytes) {
          settle(() =>
            reject(new McpHttpBodyError(`请求体超过 ${String(this.config.bodyLimitBytes)} 字节上限`, 413)),
          );
          request.resume();
          return;
        }
        chunks.push(chunk);
      };
      const onEnd = (): void => {
        settle(() => resolve(Buffer.concat(chunks).toString('utf8')));
      };
      const onError = (error: Error): void => {
        settle(() => reject(new McpHttpBodyError(`读取请求体失败：${String(error.message)}`, 400)));
      };
      const onAborted = (): void => {
        settle(() => reject(new McpHttpBodyError(`客户端在请求体读完前断开`, 400)));
      };
      request.on('data', onData);
      request.on('end', onEnd);
      request.on('error', onError);
      request.on('aborted', onAborted);
    });
  }

public static readonly ERROR_PARSE = -32700;

public static readonly ERROR_INVALID_REQUEST = -32600;

public static readonly HTTP_TIMEOUT = 408;
}
