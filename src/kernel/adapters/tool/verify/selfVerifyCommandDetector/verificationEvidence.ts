import { constants } from 'node:fs';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../../../../contracts/errors/attestError.ts';
import type { WorkspaceGuard } from '../../../../util/api/workspace.ts';

/** 单次探测的只读视图。目录、读取总量和输入深度都有硬上限，不做递归扫描。 */
export class VerificationEvidence {
  private remainingEntries = 4096;
  private remainingBytes = 4 * 1024 * 1024;

  public constructor(
    public readonly root: string,
    private readonly guard: WorkspaceGuard,
    private readonly files: Pick<typeof import('node:fs'),
      'lstatSync' | 'openSync' | 'fstatSync' | 'readSync' | 'closeSync' | 'opendirSync' | 'existsSync'>,
  ) {}

  /** 删除的文件允许不存在。现存各级均拒绝链接，避免伪装成已删除的悬空链接。 */
  public input(path: string): string | undefined {
    if (typeof path !== 'string' || path.length > 4096 || /[:\x00-\x1f]/.test(path)) return undefined;
    const clean = path.replaceAll('\\', '/').replace(/^\.\//, '');
    const parts = clean.split('/');
    if (parts.length > 32 || parts.some((part) =>
      !part || /[. ]$/.test(part) || /^(?:\.git|\.attestkern|node_modules)$/i.test(part))) return undefined;
    let parent = this.root;
    for (const [index, part] of parts.entries()) {
      parent = join(parent, part);
      const stat = this.files.lstatSync(parent, { throwIfNoEntry: false });
      if (!stat) break;
      if (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) return undefined;
    }
    return this.guard.isInside(clean) ? clean : undefined;
  }

  public file(directory: string, name: string): boolean {
    const path = join(directory, name);
    const info = this.files.lstatSync(path, { throwIfNoEntry: false });
    if (!info) return false;
    if (!info.isFile() || info.nlink !== 1 || !this.guard.isInside(path) || !this.files.existsSync(path)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '不安全的验证证据文件');
    }
    return true;
  }

  public directory(directory: string, name: string): boolean {
    const path = join(directory, name);
    return this.files.lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true && this.guard.isInside(path);
  }

  public read(directory: string, name: string): string | undefined {
    if (!this.file(directory, name)) return undefined;
    const path = join(directory, name);
    const before = this.files.lstatSync(path);
    const fd = this.files.openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = this.files.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || before.ino !== opened.ino || before.dev !== opened.dev ||
          opened.size > Math.min(256 * 1024, this.remainingBytes) || !this.guard.isInside(path)) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '验证证据文件不可安全读取');
      }
      this.remainingBytes -= opened.size;
      const bytes = Buffer.alloc(opened.size + 1);
      const count = this.files.readSync(fd, bytes, 0, bytes.length, 0);
      const after = this.files.fstatSync(fd);
      if (count !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '读取期间验证证据发生变化');
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count));
    } finally {
      this.files.closeSync(fd);
    }
  }

  public hasFileMatching(directory: string, name: string, pattern: RegExp): boolean {
    if (!this.directory(directory, name)) return false;
    const path = join(directory, name);
    const entries = this.files.opendirSync(path);
    try {
      for (let i = 0; i < 1024 && this.remainingEntries > 0; i++) {
        this.remainingEntries--;
        const entry = entries.readSync();
        if (!entry) return false;
        if (entry.isFile() && pattern.test(entry.name) && this.file(path, entry.name)) return true;
      }
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '验证目录条目超过探测上限');
    } finally {
      entries.closeSync();
    }
  }
}
