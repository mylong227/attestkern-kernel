import { isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

/** Opens a connection using the verified addresses while retaining the URL's TLS identity. */
export class PinnedFetch {
  public constructor(
    private readonly createAgent: (options: Agent.Options) => Pick<Agent, 'close' | 'destroy'>,
    private readonly nodeFetch: typeof fetch,
    private readonly transport: typeof fetch,
  ) {}

  public async run(
    input: Parameters<typeof fetch>[0],
    init: RequestInit,
    addresses: readonly string[],
    fetcher: typeof fetch = globalThis.fetch,
  ): Promise<Response> {
    const entries = addresses.map((address) => ({ address, family: isIP(address) }));
    const dispatcher = this.createAgent({
      pipelining: 0,
      connect: {
        lookup: (_hostname, options, callback) => {
          const matched = options.family === 4 || options.family === 6
            ? entries.filter((entry) => entry.family === options.family)
            : entries;
          const first = matched[0];
          if (first === undefined) {
            callback(new Error('出站连接没有已验证的地址'), '', 0);
          } else if (options.all === true) {
            callback(null, matched);
          } else {
            callback(null, first.address, first.family);
          }
        },
      },
    });
    try {
      // Fetch uses the dispatch protocol. The bundled and external Undici types
      // differ on unrelated methods such as compose.
      const options: RequestInit = {
        ...init,
        redirect: 'manual',
        dispatcher: dispatcher as unknown as NonNullable<RequestInit['dispatcher']>,
      };
      const transport = fetcher === this.nodeFetch ? this.transport : fetcher;
      const request = transport === this.transport && input instanceof Request
        ? new Request(input, init) : undefined;
      const response = await transport(request?.url ?? input,
        request === undefined ? options : this.undiciInitOf(request, options));
      // Closing waits for the streamed body; the caller must be able to read it first.
      void dispatcher.close().catch(() => undefined);
      return response;
    } catch (error) {
      await dispatcher.destroy().catch(() => undefined);
      throw error;
    }
  }
  private undiciInitOf(request: Request, options: RequestInit): RequestInit {
    const init: RequestInit & { duplex?: 'half' } = {
      ...options, method: request.method, headers: request.headers, signal: request.signal,
      ...(request.body === null ? {} : { body: request.body, duplex: 'half' }),
    };
    return init;
  }
}

export const pinnedFetch = new PinnedFetch(
  (options) => new Agent(options), globalThis.fetch, undiciFetch as unknown as typeof fetch,
);
