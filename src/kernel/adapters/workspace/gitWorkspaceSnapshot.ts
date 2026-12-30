import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { log } from '../../util/api/logging.ts';
import { WorkspaceGuard } from '../../util/api/workspace.ts';
import { BoundedFileObserver, ConditionalFileSet, conditionalFileSet } from '../../util/api/fileAccess.ts';
import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { CheckpointPreview } from '../../../contracts/ports/runtime/checkpointManager/checkpointPreview.ts';
import type { FileSnapshotEntry } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshotEntry.ts';
import type { WorkspaceSnapshotPort } from '../../../contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import type { GitWorkspaceSnapshotOptions } from "./gitWorkspaceSnapshot/gitWorkspaceSnapshotOptions.ts";
export type { GitWorkspaceSnapshotOptions } from "./gitWorkspaceSnapshot/gitWorkspaceSnapshotOptions.ts";

import type { CaptureBudget } from "./gitWorkspaceSnapshot/captureBudget.ts";

import type { CaptureContext } from "./gitWorkspaceSnapshot/captureContext.ts";

/** Git 工作区快照适配器：实现 WorkspaceSnapshotPort，适合 git 仓库内的工作树（按 HEAD 差异捕获/还原）。 */
export class GitWorkspaceSnapshot implements WorkspaceSnapshotPort {
  /** 禁 fsmonitor/钩子 + 不读系统配置：工作区里的 .git 配置不得变成宿主命令执行面。 */
  private static readonly HARDENING: readonly string[] = [
    '-c', 'core.fsmonitor=false',
    '-c', `core.hooksPath=${join(tmpdir(), 'attestkern-no-hooks')}`,
  ];

  /** git 子进程环境：只带系统变量，不继承宿主密钥。 */
  private static gitEnv(): NodeJS.ProcessEnv {
    return { ...adapterEnvironment.childProcess(), GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' };
  }

  /** 适配器名，与端口契约一致：固定为 'git'。 */
  public readonly name = 'git';

  /** 单文件默认上限：2 MiB（超过即 skipped，不进入 JSON/内存）。 */
  public static readonly DEFAULT_MAX_FILE_BYTES = ConditionalFileSet.MAX_FILE_BYTES;

  /** 单次快照默认总预算：32 MiB。 */
  public static readonly DEFAULT_MAX_TOTAL_BYTES = ConditionalFileSet.MAX_TOTAL_BYTES;

  /** 生效单文件上限（构造时归一化，非正/非有限回落默认）。 */
  private readonly maxFileBytes: number;
  /** 生效单快照总预算（构造时归一化，非正/非有限回落默认）。 */
  private readonly maxTotalBytes: number;
  private readonly files = new BoundedFileObserver();
  /** null 仅授予本实例刚捕获的不可变原件。预览开始即撤销，失败也不能退回无条件覆盖。 */
  private readonly restoreProofs = new WeakMap<FileSnapshot, string | null>();

  /**
   * @param options 单文件/总量上限（缺省 2 MiB / 32 MiB）。
   */
  public constructor(options: GitWorkspaceSnapshotOptions = {}) {
    this.maxFileBytes = GitWorkspaceSnapshot.positiveOr(
      options.maxFileBytes,
      GitWorkspaceSnapshot.DEFAULT_MAX_FILE_BYTES,
    );
    this.maxTotalBytes = GitWorkspaceSnapshot.positiveOr(
      options.maxTotalBytes,
      GitWorkspaceSnapshot.DEFAULT_MAX_TOTAL_BYTES,
    );
  }

  /** 捕获会话触碰文件相对 HEAD 的差异。
   * @param root 工作树根目录（须为 git 仓库，否则抛错）。
   * @returns 含根绝对路径与逐文件条目的快照（content 为回滚目标内容，null 表示回滚时删除）。
   */
  public async capture(root: string, mode?: 'checkpoint'): Promise<FileSnapshot> {
    // 校验为 git 仓库（非仓库则下面的命令会抛错，fail-closed）。
    await this.git(['rev-parse', '--is-inside-work-tree'], root);
    const porcelain = await this.git(['status', '--porcelain', '-z', '--untracked-files=all'], root);
    const workspaceIdentity = await conditionalFileSet.identity(root);
    const context: CaptureContext = {
      root,
      budget: {
        maxFileBytes: this.maxFileBytes,
        maxTotalBytes: this.maxTotalBytes,
        usedBytes: 0,
      },
      guard: new WorkspaceGuard(root),
    };
    const entries = await this.parsePorcelain(porcelain, context, mode);
    if (workspaceIdentity !== await conditionalFileSet.identity(root)) {
      throw new AttestError(ErrorCode.CONFLICT, '捕获快照期间暂存区已变化');
    }
    const snapshot = Object.freeze({
      root: resolve(root), entries: Object.freeze(entries.map(entry => Object.freeze(entry))), workspaceIdentity,
    });
    this.restoreProofs.set(snapshot, null);
    return snapshot;
  }

  /** 不额外落盘整个仓库。仅对最初干净且索引未变的路径读取索引原文。 */
  public async restoreTargets(root: string, snapshot: FileSnapshot): Promise<FileSnapshot> {
    if (!snapshot.workspaceIdentity || snapshot.workspaceIdentity !== await conditionalFileSet.identity(root)) {
      throw new AttestError(ErrorCode.CONFLICT, '缺少原始工作区证明或暂存区已经改变');
    }
    const entries = [...snapshot.entries];
    const known = new Set(entries.map(item => item.relPath));
    // 内容恢复后 mtime 可能变化。部分 Git 即使禁用可选锁也会重写索引，破坏刚核对的身份。
    const dirty = await this.git(['-c', 'diff.autoRefreshIndex=false', 'diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', '--'], root);
    const untracked = await this.git(['ls-files', '--others', '--exclude-standard', '-z'], root);
    const budget = { maxFileBytes: this.maxFileBytes, maxTotalBytes: this.maxTotalBytes, usedBytes: 0 };
    for (const list of [{ files: dirty, tracked: true }, { files: untracked, tracked: false }]) {
      for (const path of list.files.split('\0')) {
        if (!path || known.has(path) || /^\.attestkern(?:-checkpoints)?\//iu.test(path)) continue;
        if (entries.length >= 4096 || path.includes('\ufffd')) {
          throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '恢复范围过大或路径无法解码');
        }
        known.add(path);
        entries.push(list.tracked
          ? this.captureBytes(path, await this.gitBytes(['show', ':' + path], root), budget)
          : { relPath: path, content: null });
      }
    }
    return { ...snapshot, entries };
  }

  /** 只展示历史快照内记录的意图。缺失、冲突与无法读取必须分开处理。 */
  public async preview(root: string, snapshot: FileSnapshot): Promise<CheckpointPreview['entries']> {
    this.restoreProofs.delete(snapshot);
    const proof = await conditionalFileSet.capture(root, snapshot).then(result => result.proof, () => undefined);
    const guard = new WorkspaceGuard(root);
    const results: Array<CheckpointPreview['entries'][number]> = [];
    const seen = new Set<string>();
    let remaining = this.maxTotalBytes;
    for (const entry of snapshot.entries) {
      const path = entry.relPath;
      const key = resolve(root, path).toLowerCase();
      if (!path || seen.has(key) || resolve(snapshot.root) !== resolve(root)
        || !guard.isInside(path) || await this.hasLinkInPath(root, path)) {
        results.push({ path, action: 'conflict' });
        continue;
      }
      seen.add(key);
      if (entry.skipped) {
        results.push({ path, action: 'skipped' });
        continue;
      }
      let observed = false;
      try {
        const full = guard.resolveSafe(path);
        const info = await lstat(full, { bigint: true });
        observed = true;
        if (!info.isFile() || info.nlink !== 1n) {
          results.push({ path, action: 'conflict' });
        } else if (info.size > this.maxFileBytes || info.size > remaining) {
          results.push({ path, action: 'skipped' });
        } else if (entry.content === null) {
          results.push({ path, action: 'would-delete' });
        } else {
          const expectedSize = Buffer.byteLength(entry.content, entry.encoding ?? 'utf8');
          const charge = Math.max(Number(info.size), expectedSize);
          if (charge > this.maxFileBytes || charge > remaining) {
            results.push({ path, action: 'skipped' });
            continue;
          }
          remaining -= charge;
          const bytes = await this.files.read(full, info, charge);
          if (!bytes || await this.hasLinkInPath(root, path)) {
            results.push({ path, action: 'conflict' });
            continue;
          }
          const matches = bytes.equals(Buffer.from(entry.content, entry.encoding ?? 'utf8'));
          results.push({ path, action: matches ? 'keep' : 'would-write' });
        }
      } catch (error) {
        const missing = !observed && (error as NodeJS.ErrnoException).code === 'ENOENT';
        results.push({ path, action: missing ? (entry.content === null ? 'keep' : 'would-write') : 'conflict' });
      }
    }
    if (proof && results.every((result, index) => result.action !== 'conflict'
      && (result.action !== 'skipped' || snapshot.entries[index]?.skipped))) {
      this.restoreProofs.set(snapshot, proof);
    }
    return results;
  }

  /** 解析 `git status --porcelain -z` 输出为文件快照条目。
   * @param porcelain git status 的 NUL 分隔输出（含删除/修改/新增/重命名各状态行）。
   * @param context 捕获上下文（根 + 预算）。
   * @returns 快照条目列表：删除项取 HEAD 内容，其余取快照时刻磁盘内容（读不到回退 HEAD）。
   */
  private async parsePorcelain(
    porcelain: string,
    context: CaptureContext,
    mode?: 'checkpoint',
  ): Promise<FileSnapshotEntry[]> {
    if (porcelain.length === 0) {
      return [];
    }
    const parts = porcelain.split('\0');
    const entries: FileSnapshotEntry[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      // index < parts.length，下标必命中；`?? ''` 只为类型收口。
      /* v8 ignore next 1 */
      const part = parts[index] ?? '';
      if (part.length === 0) continue;
      // 行格式：`<XY> <path>`（XY 为 2 字符状态，其后一个空格，再是路径）。
      const status = part.slice(0, 2);
      const renamed = status.includes('R') || status.includes('C');
      if (renamed) {
        // `-z` 的重命名/复制格式（实测）：`XY 新路径\0旧路径\0`。
        // 旧实现把两个 NUL 片段都当成独立记录，旧路径片段会解析出伪路径（如 `xt`），
        // restore 时 `rm` 可能删掉工作区里的同名无关文件。
        const newPath = part.slice(3);
        const oldPath = parts[++index] ?? '';
        if (newPath.length > 0) {
          entries.push(await this.entryFor(context, newPath, 'head'));
        }
        if (oldPath.length > 0) {
          // 快照时刻旧路径已不在（重命名已完成）⇒ 回滚时必须删除它；若磁盘上还在
          //（未完全落地的重命名），则按实际内容捕获，仍以快照时刻为准。
          entries.push(await this.entryFor(context, oldPath, 'delete'));
        }
        continue;
      }
      const relPath = part.slice(3);
      if (relPath.length === 0) continue;
      // 删除：快照时刻文件已不在磁盘，回滚目标为 HEAD 版本（重建）；其余状态优先捕获
      // 快照时刻磁盘上的实际内容（读不到再回退 HEAD）。
      if (mode && /^\.attestkern(?:-checkpoints)?\//iu.test(relPath)) continue;
      entries.push(await this.entryFor(context, relPath, mode ? 'delete' : 'head'));
    }
    return entries;
  }

  /**
   * 为一个路径生成快照条目：优先读快照时刻磁盘内容。
   *
   * 2026-12-12 CR5 P2（R5-p24-6）：旧实现 `resolve + stat + readFile` 全跟随链接——
   * 工作区里一个指向区外的 symlink/junction 会把**区外内容**读进快照（数据外泄），
   * 回滚时又把链接实体化成普通文件（改坏现场、甚至写到区外）。现在：
   *  1. `WorkspaceGuard` 先做真实路径遏制（父目录 realpath + 目标不在区外）；
   *  2. `lstat` 判定链接本身：符号链接/junction **明确拒绝**并告警（`skipped`，回滚保留现场）。
   * 链接既不按链接记录（`FileSnapshotEntry` 无链接编码位），也不允许被当成普通文件实体化。
   * @param context 捕获上下文。
   * @param relPath 相对路径。
   * @param missing 磁盘读不到时的语义：`head`＝回退 HEAD 内容；`delete`＝回滚时删除（null）。
   * @returns 快照条目。
   */
  private async entryFor(
    context: CaptureContext,
    relPath: string,
    missing: 'head' | 'delete',
  ): Promise<FileSnapshotEntry> {
    const full = resolve(context.root, relPath);
    try {
      context.guard.resolveSafe(relPath);
    } catch (error) {
      log.warn('workspace.snapshot.capture.escaped', {
        root: context.root,
        relPath,
        error: ErrorMessage.of(error),
      });
      return GitWorkspaceSnapshot.skipped(relPath, 'outside-workspace-or-symlink');
    }
    try {
      // 链接（含中间目录的 junction）不按普通文件采集：既不读穿到别处，也不让回滚把链接实体化。
      if (await this.hasLinkInPath(context.root, relPath)) {
        log.warn('workspace.snapshot.capture.symlink_skipped', { root: context.root, relPath });
        return GitWorkspaceSnapshot.skipped(relPath, 'symbolic-link');
      }
      const info = await lstat(full, { bigint: true });
      if (!info.isFile()) {
        return GitWorkspaceSnapshot.skipped(relPath, 'not-a-regular-file');
      }
      if (info.size > context.budget.maxFileBytes) {
        return GitWorkspaceSnapshot.skipped(
          relPath,
          `too-large: ${String(info.size)} bytes > ${String(context.budget.maxFileBytes)}`,
        );
      }
      const bytes = await this.files.read(full, info, context.budget.maxFileBytes);
      if (!bytes || await this.hasLinkInPath(context.root, relPath)) {
        return GitWorkspaceSnapshot.skipped(relPath, 'file-changed-or-linked');
      }
      return this.captureBytes(relPath, bytes, context.budget);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return GitWorkspaceSnapshot.skipped(relPath, 'unreadable');
      }
      if (missing === 'delete') {
        return { relPath, content: null };
      }
      try {
        return this.captureBytes(
          relPath,
          await this.gitBytes(['show', `HEAD:${relPath}`], context.root),
          context.budget,
        );
      } catch {
        return { relPath, content: null };
      }
    }
  }

  /**
   * 把字节转成快照条目（文本走 UTF-8，二进制走 base64；超总量预算则 skipped）。
   * @param relPath 相对路径。
   * @param bytes 原始字节。
   * @param budget 累计预算（成功捕获时累加）。
   * @returns 快照条目。
   */
  private captureBytes(relPath: string, bytes: Buffer, budget: CaptureBudget): FileSnapshotEntry {
    if (bytes.byteLength > budget.maxFileBytes) {
      return GitWorkspaceSnapshot.skipped(
        relPath,
        `too-large: ${String(bytes.byteLength)} bytes > ${String(budget.maxFileBytes)}`,
      );
    }
    if (budget.usedBytes + bytes.byteLength > budget.maxTotalBytes) {
      return GitWorkspaceSnapshot.skipped(
        relPath,
        `snapshot-budget: ${String(budget.usedBytes + bytes.byteLength)} bytes > ${String(
          budget.maxTotalBytes,
        )}`,
      );
    }
    budget.usedBytes += bytes.byteLength;
    const text = bytes.toString('utf8');
    // 只有「UTF-8 往返逐字节相等」才按文本存；否则（二进制/非法编码）走 base64。
    // 不能只看 NUL：0x80–0xFF 的非 UTF-8 字节同样会被替换成 U+FFFD。
    const roundTrip = Buffer.from(text, 'utf8');
    if (roundTrip.length === bytes.length && roundTrip.equals(bytes)) {
      return { relPath, content: text };
    }
    return { relPath, content: bytes.toString('base64'), encoding: 'base64' };
  }

  /** 构造「已跳过」条目（restore 时保留现场，不删除）。
   * @param relPath 相对路径。
   * @param reason 跳过原因。
   * @returns 跳过条目。
   */
  private static skipped(relPath: string, reason: string): FileSnapshotEntry {
    return { relPath, content: null, skipped: true, skipReason: reason };
  }

  /**
   * 将快照写回工作树。
   *
   * 2026-12-12 CR5 P2（R5-p24-6）：快照可被持久化/篡改（`relPath: '../../x'`），且工作区里
   * 可能有指向区外的 symlink/junction。旧实现只做词法前缀判定、`writeFile` 跟随链接 ⇒ 回滚
   * 既能写到区外，又会把链接实体化成普通文件（改坏现场）。现在：词法 + `WorkspaceGuard`
   * realpath 双遏制；目标本身是链接时**明确拒绝**并告警（保留现场，不跟写）。
   * @param root 工作树根目录。
   * @param snapshot 本实例捕获的原件，其他来源或复制的快照必须重新预览或提供明确前像。
   *
   * @returns 无返回值。
   */
  public async restore(
    root: string, snapshot: FileSnapshot, expected?: FileSnapshot & { readonly identity: string },
  ): Promise<void> {
    if (expected) return conditionalFileSet.replace(root, snapshot, expected);
    // 显式低层还原兼容旧调用方；日志回滚一律提供逐文件前置条件。
    const proof = this.restoreProofs.get(snapshot);
    this.restoreProofs.delete(snapshot);
    const guard = new WorkspaceGuard(root);
    const entries: FileSnapshotEntry[] = [];
    for (const entry of snapshot.entries) {
      if (entry.skipped || !guard.isInside(entry.relPath) || await this.hasLinkInPath(root, entry.relPath)) continue;
      entries.push(entry);
    }
    if (!entries.length) return;
    const target = { ...snapshot, entries };
    const before = await conditionalFileSet.capture(root, target);
    const changes = conditionalFileSet.changes(before.files, before.files, target);
    if (!changes.target.entries.length) return;
    if (proof !== null && proof !== before.proof) {
      throw new AttestError(ErrorCode.CONFLICT, '回滚预览缺失或过期，拒绝覆盖外部编辑');
    }
    await conditionalFileSet.replace(root, changes.target, { ...changes.expected, identity: before.identity });
  }

  /**
   * 路径中（含目标本身）是否有任一链接（junction/symlink）。
   *
   * 为什么逐段 `lstat`：`relPath` 的**中间目录**也可能是 junction——只查目标本身时，
   * `linkdir/note.txt` 仍是普通文件，`writeFile` 会经链接改到别处（快照的回滚位置与记录不符）。
   * @param root 工作区根（绝对路径）。
   * @param relPath 相对路径。
   * @returns 任一段是链接（或不可判定）时为 true；路径尚不存在时为 false。
   */
  private async hasLinkInPath(root: string, relPath: string): Promise<boolean> {
    const segments = relPath.split(/[\\/]+/u).filter((segment) => segment !== '' && segment !== '.');
    let current = root;
    for (const segment of segments) {
      current = join(current, segment);
      try {
        if ((await lstat(current)).isSymbolicLink()) {
          return true;
        }
      } catch (error) {
        // 首次 ENOENT 之后的段都不存在，不可能含链接；其它错误不可判定 ⇒ 保守按有链接处理。
        return (error as NodeJS.ErrnoException).code !== 'ENOENT';
      }
    }
    return false;
  }

  /**
   * 运行 git 子命令，返回 stdout 文本（失败抛错）。
   * @param args git 参数列表（不含可执行名）。
   * @param cwd 工作树目录（git 执行上下文）。
   * @returns git 标准输出文本；命令失败（含非仓库）时 reject（fail-closed）。
   */
  /** 包含已跟踪与未忽略的新文件，使用 NUL 分隔，禁用仓库钩子。 */
  public async manifest(root: string, signal?: AbortSignal): Promise<string> {
    return this.git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root, signal);
  }

  private git(args: readonly string[], cwd: string, signal?: AbortSignal): Promise<string> {
    return new Promise((resolvePromise, reject) => {
      execFile('git', [...GitWorkspaceSnapshot.HARDENING, ...args], {
        cwd, signal,
        maxBuffer: 64 * 1024 * 1024,
        env: GitWorkspaceSnapshot.gitEnv(),
      }, (err, stdout) => {
        if (err !== null) {
          reject(err);
          return;
        }
        resolvePromise(stdout);
      });
    });
  }

  /**
   * 运行 git 子命令，返回**原始字节**（供二进制 `git show`）。
   * @param args git 参数列表（不含可执行名）。
   * @param cwd 工作树目录。
   * @returns stdout 字节；失败 reject。
   */
  private gitBytes(args: readonly string[], cwd: string): Promise<Buffer> {
    return new Promise((resolvePromise, reject) => {
      execFile(
        'git',
        [...GitWorkspaceSnapshot.HARDENING, ...args],
        { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer', env: GitWorkspaceSnapshot.gitEnv() },
        (err, stdout) => {
          if (err !== null) {
            reject(err);
            return;
          }
          resolvePromise(stdout);
        },
      );
    });
  }

  /** 归一化正数选项（非法/非正回落默认）。
   * @param value 输入值。
   * @param fallback 默认值。
   * @returns 正数。
   */
  private static positiveOr(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : fallback;
  }
}
