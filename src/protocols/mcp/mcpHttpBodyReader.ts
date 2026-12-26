import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { McpHttpBodyError } from "./mcpHttpServer/mcpHttpBodyError.ts";
import type { ParsedHttpBody } from "./mcpHttpServer/parsedHttpBody.ts";
import { McpHttp } from './mcpHttpSupport/mcpHttp.ts';
import type { NormalizedHttpConfig } from './mcpHttpSupport/normalizedHttpConfig.ts';

export class McpHttpBodyReader<Response = ServerResponse> {
  public constructor(
    private readonly config: NormalizedHttpConfig,
    private readonly respondError: (response: Response, status: number, code: number, message: string, data?: unknown) => void,
  ) {}
  public preflightMedia(request: Pick<IncomingMessage, 'headers'> & { resume(): void }, response: Response): boolean {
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
    request: Readable,
    response: Response,
  ): Promise<ParsedHttpBody | undefined> {
    let raw: string;
    try {
      raw = await this.readBody(request);
    } catch (error) {
      // 订阅监听器本身也可能抛出普通错误。只向调用方返回一次失败。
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

  private readBody(request: Readable): Promise<string> {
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
        // 事件分发会保留开始时的监听器，即使另一个回调已触发断开也可能再进入。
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
      try {
        request.on('data', onData);
        request.on('end', onEnd);
        request.on('error', onError);
        request.on('aborted', onAborted);
      } catch (error) {
        settle(() => reject(error));
      }
    });
  }

public static readonly ERROR_PARSE = -32700;

public static readonly ERROR_INVALID_REQUEST = -32600;

public static readonly HTTP_TIMEOUT = 408;
}
