import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { PluginWorkerLimits } from './worker/pluginWorkerLimits.ts';

/** 将异步插件阶段限制在既有激活/停机时限内。 */
export class PluginDeadline {
  public constructor(
    private readonly signal?: AbortSignal,
    private readonly timeoutMs: number = PluginWorkerLimits.DEFAULT_ACTIVATION_TIMEOUT_MS,
  ) {}

  public async wait<T>(operation: Promise<T>): Promise<T> {
    this.signal?.throwIfAborted();
    let timer: NodeJS.Timeout;
    let cancel: () => void;
    const expired = new Promise<never>((_, reject) => {
      cancel = () => reject(new AttestError(ErrorCode.TIMEOUT, '插件操作取消或超时'));
      timer = setTimeout(cancel, this.timeoutMs);
      this.signal?.addEventListener('abort', cancel, { once: true });
    });
    try {
      return await Promise.race([operation, expired]);
    } finally {
      clearTimeout(timer!);
      this.signal?.removeEventListener('abort', cancel!);
    }
  }
}
