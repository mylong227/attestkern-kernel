import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { WorkspaceGuard } from '../util/api/workspace.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { cpSync, mkdtempSync, promises as fsp, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { KeyedReadWriteLock } from '../../foundation/concurrency/keyedReadWriteLock.ts';
import { log } from '../util/api/logging.ts';
import { CancelledError } from '../../foundation/cancelledError.ts';
import type { Worktree } from "./worktreeOps/worktree.ts";
import type { WorktreeChanges } from "./worktreeOps/worktreeChanges.ts";

/**
 * 管理子代理隔离工作树的创建、改动收集与清理。
 */
export class WorktreeOps {
  public constructor(
    private readonly locks: KeyedReadWriteLock,
    private readonly execute: (
      command: 'git',
      args: readonly string[],
      options: { readonly cwd: string; readonly timeout: number; readonly signal?: AbortSignal | undefined; readonly maxBuffer?: number },
    ) => Promise<{ readonly stdout: string }>,
    private readonly files: {
      readonly createCopyDirectory: (name: string) => string;
      readonly copy: typeof cpSync;
      readonly remove: typeof fsp.rm;
      readonly mkdir: typeof mkdirSync;
      readonly write: typeof writeFileSync;
    },
  ) {}

  /**
   * 同仓库的创建和清理按顺序执行。最后一个等待者退出时释放锁记录。
   * @param repoRoot string
   * @param fn () => Promise<T>
   * @returns Promise<T>
   */
  public async withWorktreeLock<T>(repoRoot: string, fn: () => Promise<T>): Promise<T> {
    const release = await this.locks.acquireWrite(repoRoot);
    try {
      return await fn();
    } finally {
      release();
    }
  }
  /**
   * 清洗为 git 分支安全字符（仅保留字母数字、点、下划线、连字符）。
   * @param name string
   * @returns string
   */
  public sanitizeName(name: string): string {
    return name.replace(/[^a-zA-Z0-9._-]/g, '-');
  }
  /**
   * C7 收口：原顶层内部函数迁入宿主类。
   *
   * 时间上界（2026-10-01 审计）：此处 git 调用原先**无 timeout、无取消** —— 凭证交互提示、
   * `.git/index.lock` 争用、Windows Defender 扫描等都会让命令阻塞不返回；而调用点位于
   * 子代理并发闸门**内部**，且 `subagent` 在调度器里是串行屏障，一个挂住的 worktree
   * 创建会把整个回合永久黑洞。故每条 git 命令一律带 {@link GIT_TIMEOUT_MS} 上界，
   * 并透传会话取消信号（中止即拒绝，不启动或降级为目录拷贝）。
   *
   * @param repoRoot string
   * @param name string
   * @param signal AbortSignal | undefined
   * @returns Promise<Worktree>
   */
  public async createWorktreeUnsafe(
    repoRoot: string,
    name: string,
    signal?: AbortSignal | undefined,
  ): Promise<Worktree> {
    const safe = this.sanitizeName(name);
    const wtPath = join(repoRoot, WORKTREE_DIR, safe);
    const branch = `attestkern-sub-${safe}`;
    let cleanupFailed = false;
    try {
      signal?.throwIfAborted();
      new WorkspaceGuard(repoRoot).resolveSafe(join(WORKTREE_DIR, safe));
      await this.execute('git', ['worktree', 'add', '-b', branch, wtPath], {
        cwd: repoRoot,
        timeout: GIT_TIMEOUT_MS,
        signal,
      });
      return {
        path: wtPath,
        isolated: 'worktree',
        cleanupFailed: () => cleanupFailed,
        cleanup: async () => {
          // 2026-09-22 修（审计 P3）：清理此前**在锁外**跑、且失败被静默吞掉
          // ⇒ 并发派生/结束时抢 git 锁会残留 `.attestkern-worktrees/<id>` 与 `attestkern-sub-*` 分支，
          // 而且没有任何日志可归因。现与创建共用同一把按 repoRoot 的锁，失败一律 log.warn。
          await this.withWorktreeLock(repoRoot, async () => {
            await this.execute('git', ['worktree', 'remove', '--force', wtPath], {
              cwd: repoRoot,
              timeout: GIT_TIMEOUT_MS,
            }).catch(() => {
              cleanupFailed = true;
              log.warn('worktree.cleanup.failed', { step: 'worktree-remove' });
            });
            await this.execute('git', ['branch', '-D', branch], {
              cwd: repoRoot,
              timeout: GIT_TIMEOUT_MS,
            }).catch(() => {
              cleanupFailed = true;
              log.warn('worktree.cleanup.failed', { step: 'branch-delete' });
            });
          });
        },
      };
    } catch (error) {
      // 取消与超时都不降级为整目录拷贝：目录拷贝是重 IO（大仓可到 GB 级），取消后再拷
      // 等于把「用户喊停」变成「更久地不停」；直接向上抛，由调用方转为失败结果。
      if (signal?.aborted === true) {
        throw new CancelledError(CancelledError.reasonOf(signal));
      }
      // fail-closed：目录拷贝隔离，明确非 worktree 隔离。
      // 隔离区放在 repoRoot 之外（os.tmpdir），避免把目录拷进自身子目录而触发
      // ERR_FS_CP_EINVAL 自拷贝错误；同时过滤运行时/依赖目录（.git / .attestkern-* /
      // node_modules / dist），既不污染隔离区，也避免并发派生时拷到别的子智能体
      // 仍在占用的 .attestkern-storage 而 EIO（Access is denied）。
      // 由目录适配器原子分配唯一目录，同名并发任务互不覆盖。
      const copyPath = this.files.createCopyDirectory(safe);
      const cleanup = async (): Promise<void> => this.files.remove(copyPath, { recursive: true, force: true });
      try {
        this.files.copy(repoRoot, copyPath, {
          recursive: true,
          // 2026-11-11 审计 P2：按路径**段**（basename）匹配，不用子串——`.github`
          // 曾被 `includes('.git')` 误伤整目录排除（`distribution` 同理误中 `dist`）。
          filter: (src) => {
            const base = basename(src);
            return (
              base !== '.git' &&
              base !== '.attestkern' &&
              base !== WORKTREE_DIR &&
              base !== '.attestkern-storage' &&
              base !== 'node_modules' &&
              base !== 'dist'
            );
          },
        });
      } catch (copyError) {
        await cleanup();
        throw copyError;
      }
      return {
        path: copyPath,
        isolated: 'copy',
        cleanup,
      };
    }
  }

  /**
   * 为某个子智能体创建隔离的文件系统工作树。
   *
   * 优先使用 git worktree 分支隔离；当 git 不可用或命令失败时，fail-closed
   * 降级为整目录拷贝（绝不静默共享父工作区），并在结果中标记 isolated:'copy'。
   * @param repoRoot 仓库根目录（worktree 挂载基准）。
   * @param name 子智能体名（清洗后作分支与目录名）。
   * @param signal 会话取消信号（可选）：给出时在飞 git 命令随取消中止，不再等其自然完成。
   * @returns 隔离工作树（含清理回调）。
   */
  public async createWorktree(
    repoRoot: string,
    name: string,
    signal?: AbortSignal | undefined,
  ): Promise<Worktree> {
    return this.withWorktreeLock(repoRoot, () =>
      this.createWorktreeUnsafe(repoRoot, name, signal),
    );
  }

  /**
   * 创建隔离工作树 → 执行 fn(path) → 无论成败均 cleanup（finally）。
   */
  public async withWorktree<T>(
    repoRoot: string,
    name: string,
    fn: (path: string) => Promise<T>,
  ): Promise<T> {
    const worktree = await this.createWorktree(repoRoot, name);
    try {
      return await fn(worktree.path);
    } finally {
      await worktree.cleanup();
    }
  }

  /**
   * 采集改动时**必须排除**的运行期目录（相对隔离树根）。
   *
   * 为什么必须有它：子会话的存储被重定位到隔离工作树内（`SubagentRuntimeFactory`），
   * 于是 `.attestkern-storage/<子会话>.jsonl` 天然出现在 `git status` 里。不排除的实测后果
   * （2026-10-06 真实模型跑测）：两个子代理的 patch 各是 **24–32 KB 的会话日志**，
   * 改动清单只报「`.attestkern-storage/sess_xxx.jsonl`」这**一个**文件——主代理收到的是
   * 「有改动 + 一份日志」，据此**把噪声当业务改动**，而真正的源码改动在哪一无所知。
   *
   * 与 `.gitignore` 的分工：这**不能**只靠用户的 `.gitignore`——它未必覆盖 `.attestkern-storage/`
   * （本仓 `.gitignore` 就只写了 `.attestkern/`），而采集是对**任意用户工作区**都要成立的机制。
   */
  private readonly RUNTIME_EXCLUDE: readonly string[] = [
    '.attestkern-storage',
    '.attestkern',
    '.attestkern-worktrees',
    'node_modules',
  ];

  /**
   * git pathspec 的「递归通配」后缀。
   *
   * 为什么拆成常量：审计规则 `scripts/auditStandards.mjs` 的「JSDoc 续行缩进」检查用 TS scanner
   * 逐个 token 扫，遇到**模板字面量里的**注释起始符号会误判成注释起点、把后面的真 JSDoc 一起吞掉
   * （该规则已修，见 `jsdocIndentViolations` 的模板分支）；这里同时用常量拼接，让后缀只有一处定义。
   */
  private readonly PATHSPEC_GLOB = `/${'**'}`;

  /**
   * 采集隔离工作树里的**改动**为 unified patch（2026-10-03 第六轮修看板 §8.1）。
   *
   * 存在理由：子代理的写入落在隔离工作树里，而 `cleanup()` 是 `git worktree remove --force`
   * **+ `git branch -D`** ⇒ 改动**静默消失**（父代理仍收到 `ok:true`）。本方法在清理**之前**把改动
   * 取出来，交给编排层落盘成可 `git apply` 的工件。
   *
   * 口径：
   *  - 先 `git add -A`——否则**未跟踪文件**（子代理最常产出的形态：新建文件）不会进 diff；
   *  - **排除运行期目录**（{@link RUNTIME_EXCLUDE}）：子会话自己的会话存储（`.attestkern-storage/*.jsonl`）
   *    就落在隔离树里，若不排除，patch 会变成几十 KB 的会话日志、改动清单只剩那一个文件，
   *    主代理据此**把噪声当成业务改动**（2026-10-06 真实模型跑测实测的误导性证据）；
   *  - patch 用 `git diff --cached --binary HEAD`（二进制也标记得出）；
   *  - 超过 {@link PATCH_MAX_BYTES} 时只保留前一段并置 `truncated`（**不抛错**：采集是增强，
   *    不得因为一次大改动让子代理结果变成失败）。
   * @param wtPath 隔离工作树路径。
   * @returns 改动文件列表 + patch（无改动时两者皆空）。
   */
  public async collectChanges(wtPath: string, base?: string): Promise<WorktreeChanges> {
    if (base && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(base)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的子工作区起点');
    }
    const exclude = this.RUNTIME_EXCLUDE.map(
      (dir) => `:(exclude)${dir}${this.PATHSPEC_GLOB}`,
    );
    await this.execute('git', ['add', '-A', '--', '.', ...exclude], {
      cwd: wtPath,
      timeout: GIT_TIMEOUT_MS,
    });
    const status = await this.execute('git', ['diff', '--cached', '--name-only', '--no-renames', '-z', ...(base ? [base] : []), '--', '.', ...exclude], {
      cwd: wtPath,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: STATUS_MAX_BYTES,
    });
    const files = status.stdout.split('\0').filter(Boolean);
    if (files.length === 0) {
      return { files: [], patch: '', truncated: false };
    }
    try {
      const diff = await this.execute('git', ['diff', '--cached', '--binary', '--no-ext-diff', '--no-renames', base ?? 'HEAD', '--', '.', ...exclude], {
        cwd: wtPath,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: PATCH_MAX_BYTES * 2,
      });
      if (Buffer.byteLength(diff.stdout) > PATCH_MAX_BYTES || diff.stdout.includes('\ufffd')) {
        return { files, patch: diff.stdout.slice(0, PATCH_MAX_BYTES), truncated: true };
      }
      return { files, patch: diff.stdout, truncated: false };
    } catch {
      // 超大 / 超时 / git 异常：保留文件清单（这部分便宜且足够让调用方知道"有改动"），patch 标为截断。
      return { files, patch: '', truncated: true };
    }
  }

  /**
   * 把改动 patch 落到工作区内的运行目录（gitignored），返回**工作区相对路径**供 `git apply`。
   * @param workspaceRoot 工作区根（绝对路径）。
   * @param sessionId 子会话 ID（文件名）。
   * @param changes 采集到的改动。
   * @returns 落盘信息（相对路径在 POSIX 分隔口径下）。
   */
  public async persistChanges(
    workspaceRoot: string,
    sessionId: string,
    changes: WorktreeChanges,
  ): Promise<{ readonly relativePath: string; readonly bytes: number; readonly digest: string }> {
    const guard = new WorkspaceGuard(workspaceRoot);
    const dir = guard.resolveSafe(SUBAGENT_PATCH_DIR);
    this.files.mkdir(dir, { recursive: true });
    const name = `${this.sanitizeName(sessionId)}.patch`;
    const abs = guard.resolveSafe(join(SUBAGENT_PATCH_DIR, name));
    if (abs !== join(dir, name)) throw new AttestError(ErrorCode.CONFLICT, '候选保存目录已变化');
    const body =
      `${changes.patch}\n` +
      (changes.truncated
        ? `# [attestkern] patch 因超过上限被截断（上方为前一段），完整改动请查子会话轨迹\n`
        : '');
    this.files.write(abs, body, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return {
      relativePath: `${SUBAGENT_PATCH_DIR}/${name}`,
      bytes: Buffer.byteLength(body, 'utf8'),
      digest: createHash('sha256').update(body).digest('hex'),
    };
  }
}

const execFileAsync = promisify(execFile);

/**
 * 单条 git 命令的时间上界（毫秒）。
 *
 * 本地 worktree add/remove/branch -D 都是毫秒级操作；30s 已覆盖最慢的
 * `.git/index.lock` 争用与杀毒扫描，再久必然是挂住（凭证提示 / 死锁）而非慢。
 * 存在理由见 `createWorktreeUnsafe` 注释（无上界 + 卡在并发闸门内 = 整回合黑洞）。
 */
const GIT_TIMEOUT_MS = 30_000;
export type { Worktree } from "./worktreeOps/worktree.ts";
export type { WorktreeChanges } from "./worktreeOps/worktreeChanges.ts";

/** 子代理改动 patch 的落盘目录（工作区内、已被 `.gitignore` 的 `.attestkern/`）。 */
const SUBAGENT_PATCH_DIR = '.attestkern/subagent-patches';

/** 单个 patch 的字节上限（超过即截断并标注；4 MiB 远大于正常代码改动）。 */
const PATCH_MAX_BYTES = 4 * 1024 * 1024;
/** `git status --porcelain` 的输出上限（仅文件清单，1 MiB 足够）。 */
const STATUS_MAX_BYTES = 1024 * 1024;

/** 子智能体隔离工作树根目录名。 */
const WORKTREE_DIR = '.attestkern-worktrees';

// 所有编排器共用进程内的仓库锁。锁只持有活跃操作，空闲键由 KeyedReadWriteLock 回收。
export const worktreeOps = new WorktreeOps(new KeyedReadWriteLock(), execFileAsync, {
  createCopyDirectory: (name) => mkdtempSync(join(tmpdir(), `attestkern-wt-${name}-${process.pid}-`)),
  copy: cpSync,
  remove: fsp.rm,
  mkdir: mkdirSync,
  write: writeFileSync,
});
