import { isIP } from 'node:net';
import { Agent } from 'undici';

/** Opens a connection using the verified addresses while retaining the URL's TLS identity. */
export class PinnedFetch {
  public static async run(
    input: Parameters<typeof fetch>[0],
    init: RequestInit,
    addresses: readonly string[],
    fetcher: typeof fetch = globalThis.fetch,
  ): Promise<Response> {
    const entries = addresses.map((address) => ({ address, family: isIP(address) }));
    const dispatcher = new Agent({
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
      const response = await fetcher(input, options);
      // Closing waits for the streamed body; the caller must be able to read it first.
      void dispatcher.close().catch(() => undefined);
      return response;
    } catch (error) {
      await dispatcher.destroy().catch(() => undefined);
      throw error;
    }
  }
}
