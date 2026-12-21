import { resolve } from 'node:path';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { FileLock } from './fileLock.ts';
import { RenewingFileLock } from './renewingFileLock.ts';

/** 为每次会话执行创建独立租约。宿主提供与旧进程一致的存储目标路径，不含锁后缀。 */
export class FileSessionLease {
  public constructor(private readonly targetOf: (sessionId: string) => string) {}

  /** 与普通写锁分离。竞争时立即拒绝，成功后由调用方在 finally 中释放。 */
  public async reserveCreation(sessionId: string, onLost?: () => void): Promise<() => void> {
    const target = resolve(this.targetOf(sessionId)) + '.create';
    const lock = new RenewingFileLock(new FileLock(target, { waitMs: 0 }), onLost);
    if (!lock.tryAcquire()) throw new AttestError(ErrorCode.SESSION_BUSY, '同名会话正在执行');
    return () => lock.release();
  }
}
