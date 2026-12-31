import type { ServerResponse } from 'node:http';
import type { RpcMessage } from '../../contracts/server/jsonRpc.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { McpSseResponseTransport } from './mcpSseResponseTransport.ts';

/** 一次 POST 的进度和最终响应共用一条流。没有进度时保留原 HTTP 状态及 JSON 响应。 */
export class McpProgressStream {
  private readonly controller = new AbortController();
  private last = -Infinity;
  private closed = false;

  public constructor(private readonly response: ServerResponse, private readonly token: string | number) {
    response.once('close', this.disconnected);
  }

  public static tokenOf(meta: unknown): string | number | undefined {
    const token = Shape.isObject(meta) ? meta['progressToken'] : undefined;
    return typeof token === 'string' || (typeof token === 'number' && Number.isFinite(token)) ? token : undefined;
  }

  public get signal(): AbortSignal { return this.controller.signal; }

  private readonly disconnected = (): void => {
    this.controller.abort();
    this.close();
  };

  public readonly reportProgress = (progress: number, total?: number): void => {
    if (this.closed || this.response.destroyed || this.response.writableNeedDrain ||
        !Number.isFinite(progress) || progress < 0 || progress <= this.last ||
        (total !== undefined && (!Number.isFinite(total) || progress > total))) return;
    if (!this.response.headersSent) {
      this.response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    this.last = progress;
    this.response.write(this.encode({
      jsonrpc: '2.0', method: 'notifications/progress',
      params: { progressToken: this.token, progress, ...(total === undefined ? {} : { total }) },
    }));
  };

  public finish(reply?: RpcMessage): boolean {
    if (this.closed || this.response.destroyed) return true;
    if (!this.response.headersSent) return false;
    this.response.end(reply ? this.encode(reply) : undefined);
    return true;
  }

  private encode(message: RpcMessage): string {
    return McpSseResponseTransport.encode({ event: 'message', data: JSON.stringify(message) });
  }

  public close(): void {
    this.closed = true;
    this.response.off('close', this.disconnected);
  }
}
