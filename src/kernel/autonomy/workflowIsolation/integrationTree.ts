import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { BoundedFileObserver } from '../../util/api/fileAccess.ts';

/** 委派与集成共用的父树基线。只读取 Git 及相对 HEAD 改动的文件，不把内部产物计入候选。 */
export class IntegrationTree {
  public static readonly GIT_TIMEOUT_MS = 30_000;
  public static readonly MAX_BYTES = 64 * 1024 * 1024;
  public constructor(private readonly files: BoundedFileObserver) {}

  public git(root: string, args: readonly string[], input?: Buffer): Buffer {
    return execFileSync('git', ['-C', root, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', ...args], {
      maxBuffer: IntegrationTree.MAX_BYTES, timeout: IntegrationTree.GIT_TIMEOUT_MS, stdio: 'pipe', input,
    });
  }

  public head(root: string): string {
    if (this.git(root, ['rev-parse', '--show-prefix']).toString().trim()) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '隔离工作区必须是仓库根目录');
    }
    return this.git(root, ['rev-parse', '--verify', 'HEAD']).toString().trim();
  }

  public names(root: string, args: readonly string[]): string[] {
    const names = new TextDecoder('utf-8', { fatal: true }).decode(this.git(root, args)).split('\0').filter(Boolean);
    if (names.length > 4096) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '隔离工作树变更过多');
    return names;
  }

  public async revision(root: string, head = this.head(root), signal?: AbortSignal) {
    const names = (): string[] => [...new Set([
      ...this.names(root, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', head, '--']),
      ...this.names(root, ['ls-files', '--others', '--exclude-standard', '-z']).filter(
        path => !/^\.attestkern(?:-storage|-worktrees)?\//iu.test(path)),
    ])].sort();
    const paths = names();
    const hash = createHash('sha256').update(head);
    let remaining = IntegrationTree.MAX_BYTES;
    const identities = new Map<string, string | undefined>();
    const canonical = realpathSync(root);
    for (const path of paths) {
      signal?.throwIfAborted();
      const file = resolve(canonical, path);
      const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      identities.set(file, info && this.files.identity(info));
      if (!info) {
        hash.update(JSON.stringify([path, null]));
        continue;
      }
      if (!info.isFile() || info.nlink !== 1n || info.size > remaining || realpathSync(file) !== file) {
        throw new AttestError(ErrorCode.CONFLICT, '工作树存在无法确认的文件');
      }
      const digest = await this.files.digest(file, info, signal);
      if (!digest) throw new AttestError(ErrorCode.CONFLICT, '文件在检查期间发生变化');
      remaining -= Number(info.size);
      hash.update(JSON.stringify([path, String(info.mode), digest]));
    }
    if (this.head(root) !== head || JSON.stringify(names()) !== JSON.stringify(paths)) {
      throw new AttestError(ErrorCode.CONFLICT, '工作树基线发生变化');
    }
    for (const [file, identity] of identities) {
      signal?.throwIfAborted();
      const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (identity !== (info && this.files.identity(info)) || (info && realpathSync(file) !== file)) {
        throw new AttestError(ErrorCode.CONFLICT, '扫描期间工作树文件身份改变');
      }
    }
    return { head, digest: hash.digest('hex'), dirty: paths.length > 0, paths };
  }
}
