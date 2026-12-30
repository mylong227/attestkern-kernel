import { createHash } from 'node:crypto';
import {
  closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { PluginWorkerLimits } from './worker/pluginWorkerLimits.ts';

/** 在有界内存中固化制品字节，摘要、落盘与校验使用同一份快照。 */
export class PluginArtifacts {
  public static readonly MANIFEST = 'attestkern.plugin.json';
  // 本地包与受管快照采用统一的格式上限，目录也占用条目额度。
  private static readonly MAX_ENTRIES = 4096;
  private static readonly MAX_BYTES = 64 * 1024 * 1024;

  public constructor(private readonly now = Date.now) {}

  public read(root: string, signal?: AbortSignal): Map<string, Buffer> {
    const files = new Map<string, Buffer>();
    const deadline = this.now() + PluginWorkerLimits.DEFAULT_ACTIVATION_TIMEOUT_MS;
    const pending = [''];
    let remaining = PluginArtifacts.MAX_BYTES;
    let count = 0;
    while (pending.length > 0) {
      const path = pending.pop()!;
      const absolute = join(root, path);
      const stat = lstatSync(absolute);
      if (stat.isDirectory()) {
        const directory = opendirSync(absolute);
        try {
          for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
            if (++count > PluginArtifacts.MAX_ENTRIES) this.tooLarge();
            pending.push(path === '' ? entry.name : path + '/' + entry.name);
          }
        } finally {
          directory.closeSync();
        }
      } else {
        if (!stat.isFile() || stat.nlink !== 1) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件快照拒绝链接或非常规文件');
        }
        if (stat.size > remaining) this.tooLarge();
        remaining -= stat.size;
        const fd = openSync(absolute, 'r');
        try {
          const actual = fstatSync(fd);
          const bytes = Buffer.alloc(stat.size);
          if (actual.ino !== stat.ino || actual.dev !== stat.dev || actual.size !== stat.size ||
              readSync(fd, bytes) !== stat.size) {
            throw new AttestError(ErrorCode.CONFLICT, '读取时制品发生变化');
          }
          files.set(path, bytes);
        } finally {
          closeSync(fd);
        }
      }
      signal?.throwIfAborted();
      if (this.now() > deadline) throw new AttestError(ErrorCode.TIMEOUT, '插件快照超时');
    }
    return files;
  }

  /** 固定顺序和长度前缀避免路径/内容拼接歧义。 */
  public digest(files: ReadonlyMap<string, Buffer>): string {
    const hash = createHash('sha256');
    let total = 0;
    // 安装器可能补入清单或 package.json。计算最终制品时，父目录与文件都占用条目。
    const directories = new Set<string>();
    for (const path of [...files.keys()].sort()) {
      for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
        directories.add(path.slice(0, i));
      }
      if (files.size + directories.size > PluginArtifacts.MAX_ENTRIES) this.tooLarge();
      const bytes = files.get(path)!;
      total += bytes.length;
      if (total > PluginArtifacts.MAX_BYTES) this.tooLarge();
      hash.update(JSON.stringify([path, bytes.length])).update(bytes);
    }
    return hash.digest('hex');
  }

  /** 只写入全新目录，禁止复用已有链接或覆盖同名文件。 */
  public write(directory: string, files: ReadonlyMap<string, Buffer>): void {
    mkdirSync(dirname(directory), { recursive: true });
    mkdirSync(directory, { mode: 0o700 });
    for (const [path, bytes] of files) {
      const target = join(directory, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { mode: 0o600, flag: 'wx', flush: true });
    }
  }

  public data(directory: string): Map<string, Buffer> {
    const files = existsSync(directory) ? this.read(directory) : new Map<string, Buffer>();
    for (const [key, value] of files) {
      if (!/^[A-Za-z0-9._-]{1,128}\.json$/u.test(key) || value.length > PluginWorkerLimits.CAPABILITY_STORE_MAX_BYTES) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件受管数据格式或容量不合法');
      }
      JSON.parse(value.toString());
    }
    return files;
  }

  private tooLarge(): never {
    throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '插件文件数量或总字节超限');
  }
}
