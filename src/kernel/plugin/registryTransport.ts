import { get } from 'node:https';
import { ErrorMessage } from '../../foundation/errorMessage.ts';

/** 共用有界的 HTTPS 读取，索引和安装包保留各自的超时及错误语义。 */
export class RegistryTransport {
  public constructor(
    private readonly maxResponseBytes: number,
    private readonly request: typeof get = get,
  ) {}

  /** 读取 registry 索引，可作为 RemoteFetcher 直接传递。 */
  public readonly httpsJson = async (url: string, timeoutMs = 5000): Promise<unknown> => {
    const bytes = await this.download(url, timeoutMs, 'index');
    try {
      return JSON.parse(bytes.toString('utf8')) as unknown;
    } catch (error) {
      return Promise.reject(new Error(`registry 响应非 JSON: ${ErrorMessage.of(error)}`));
    }
  };

  /** 原样返回包字节，可作为 RemoteDownloader 直接传递。 */
  public readonly httpsBuffer = (url: string, timeoutMs = 10_000): Promise<Buffer> =>
    this.download(url, timeoutMs, 'bundle');

  private download(url: string, timeout: number, kind: 'index' | 'bundle'): Promise<Buffer> {
    const index = kind === 'index';
    return new Promise((resolve, reject) => {
      const request = this.request(url, { timeout }, (response) => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          response.resume();
          reject(new Error(index ? `registry 响应异常: ${status}` : `下载失败: ${url} (${status})`));
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('error', reject);
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > this.maxResponseBytes) {
            reject(new Error(index ? 'registry 响应过大' : `下载过大: ${url}`));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve(Buffer.concat(chunks)));
      });
      request.on('timeout', () => request.destroy(new Error(index ? 'registry 请求超时' : `下载超时: ${url}`)));
      request.on('error', reject);
    });
  }
}
