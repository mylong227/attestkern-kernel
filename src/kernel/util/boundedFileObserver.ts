import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

/** 仅按预算内的已知文件大小读取；路径被替换或内容在读取期间改变时不返回数据。 */
export class BoundedFileObserver {
  public identity(stat: BigIntStats): string {
    return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join('/');
  }

  /** 版本仅需摘要，逐块读取，不把大文件当成可恢复快照。 */
  public async digest(path: string, expected: BigIntStats, signal?: AbortSignal): Promise<string | undefined> {
    if (!expected.isFile() || expected.nlink !== 1n || !Number.isSafeInteger(Number(expected.size))) return undefined;
    const original = this.identity(expected);
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (this.identity(await handle.stat({ bigint: true })) !== original) return undefined;
      const hash = createHash('sha256');
      let remaining = Number(expected.size);
      const chunk = Buffer.alloc(Math.min(remaining, 64 * 1024));
      while (remaining > 0) {
        signal?.throwIfAborted();
        const read = await handle.read(chunk, 0, Math.min(remaining, chunk.length));
        if (read.bytesRead === 0) return undefined;
        hash.update(chunk.subarray(0, read.bytesRead));
        remaining -= read.bytesRead;
      }
      if (this.identity(await handle.stat({ bigint: true })) !== original
        || this.identity(await lstat(path, { bigint: true })) !== original) return undefined;
      return hash.digest('hex');
    } finally {
      await handle.close();
    }
  }

  public async read(path: string, expected: BigIntStats, limit: number): Promise<Buffer | undefined> {
    if (!expected.isFile() || expected.nlink !== 1n || expected.size > limit) return undefined;
    const original = this.identity(expected);
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (this.identity(await handle.stat({ bigint: true })) !== original) return undefined;
      const data = Buffer.alloc(Number(expected.size) + 1);
      const { bytesRead } = await handle.read(data);
      if (bytesRead !== Number(expected.size)
        || this.identity(await handle.stat({ bigint: true })) !== original
        || this.identity(await lstat(path, { bigint: true })) !== original) return undefined;
      return data.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }
}
