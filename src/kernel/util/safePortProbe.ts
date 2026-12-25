import { createServer } from 'node:net';

/** 以临时监听分配一个系统端口再关闭；实际网络 I/O 仅在该适配器实例中。 */
export class SafePortProbe {
  public allocate(host: string): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const probe = createServer();
      const onError = (error: unknown): void => {
        probe.off('error', onError);
        reject(error);
      };
      probe.once('error', onError);
      probe.listen(0, host, () => {
        probe.off('error', onError);
        const address = probe.address();
        const port = typeof address === 'object' && address !== null ? address.port : 0;
        probe.close(() => { resolve(port); });
      });
    });
  }
}
