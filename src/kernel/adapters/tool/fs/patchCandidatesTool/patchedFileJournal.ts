/**
 * 候选补丁试跑的**崩溃恢复日志**（R3-U4，2026-12-12）。
 *
 * 问题：`patch_candidates` 的验证是「把候选临时写入真实文件 → 跑真实测试 → 恢复原文」。
 * 测试命令必须跑在真实路径上（工作区相对路径、构建缓存、tsconfig 都指向它），所以无法真的
 * 换成临时副本；而进程在「已写候选、未恢复」之间被杀（Ctrl-C / OOM / 断电）时，**原文件
 * 就再也没人知道了**——工作区停在补丁后状态且没有任何记录。
 *
 * 方案：写候选**之前**先把「原文 + 候选内容」落一份恢复日志（原子写）。正常路径在恢复
 * 成功后删除日志；崩溃留下的日志在下次调用 `patch_candidates` 时被 `recover()` 消费：
 * 只有当前内容**正是该候选写入的内容**时才还原原文（别人改过的内容一律不动，绝不覆盖）。
 */
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicFileWriter } from '../../../../util/api/fileAccess.ts';
import { ErrorMessage } from '../../../../../foundation/errorMessage.ts';
import { log } from '../../../../util/api/logging.ts';
import { TextBom } from '../../../../../foundation/textBom.ts';
import { WorkspaceGuard } from '../../../../util/api/workspace.ts';

import type { PatchedFileJournalEntry } from "./patchedFileJournal/patchedFileJournalEntry.ts";
import type { JournalDocument } from "./patchedFileJournal/journalDocument.ts";
export type { PatchedFileJournalEntry } from "./patchedFileJournal/patchedFileJournalEntry.ts";

/** 候选试跑的崩溃恢复日志（每个工作区一个实例即可，无状态）。 */
export class PatchedFileJournal {
  /**
   * 恢复日志目录（工作区内、通常被 gitignore；不自动回收，由恢复流程自己删）。
   *
   * 刻意与留档目录 `.attestkern/patch-candidates/` **平级**而不是它的子目录：留档清单的
   * 语义是「验证期间被第三方改动的内容备份」，日志混进去会让「留档了几份」这类计数漂移。
   */
  public static readonly DIR = '.attestkern/patch-candidates-journal';

  /**
   * @param root 工作区根（日志与目标的归属边界）。
   */
  public constructor(
    private readonly root: string,
    private readonly writer: Pick<typeof atomicFileWriter, 'write' | 'remove'> = atomicFileWriter,
  ) {}

  /**
   * 落一份恢复日志。
   *
   * @param entries 本次试跑会改动的目标及其原文/候选内容。
   * @returns 日志的相对路径；写盘失败时 undefined（调用方据此**放弃试跑**，不制造无日志的写入）。
   */
  public async record(entries: readonly PatchedFileJournalEntry[]): Promise<string | undefined> {
    if (entries.length === 0) {
      return undefined;
    }
    const document: JournalDocument = { version: 1, entries };
    const relative = `${PatchedFileJournal.DIR}/${String(Date.now())}-${randomUUID()}.json`;
    try {
      await this.writer.write(resolve(this.root, relative), `${JSON.stringify(document)}\n`, {
        preserveMode: false,
      });
      return relative;
    } catch (error) {
      log.warn('tool.patch_candidates.journal.failed', { error: ErrorMessage.of(error) });
      return undefined;
    }
  }

  /**
   * 删除一份恢复日志（正常收尾）。
   * @param relative {@link record} 返回的相对路径（undefined = 无日志）。
   * @returns 删除完成（失败只告警：残留日志会在下次调用时重新核对一遍）。
   */
  public async clear(relative: string | undefined): Promise<void> {
    if (relative === undefined) {
      return;
    }
    try {
      await this.writer.remove(resolve(this.root, relative));
    } catch (error) {
      log.warn('tool.patch_candidates.journal.clear_failed', {
        journal: relative,
        error: ErrorMessage.of(error),
      });
    }
  }

  /**
   * 消费全部残留日志：只还原「当前内容 == 该候选写入的内容」的目标。
   *
   * @returns 已还原的目标相对路径（按日志顺序）。
   */
  public async recover(): Promise<readonly string[]> {
    const restored: string[] = [];
    for (const journal of await this.journals()) {
      const entries = await this.entriesOf(journal);
      if (entries === undefined) {
        continue;
      }
      let unresolved = false;
      for (const entry of entries) {
        const outcome = await this.restoreEntry(entry);
        if (outcome === 'restored') {
          restored.push(entry.target);
        } else if (outcome === 'error') {
          unresolved = true;
        }
      }
      // 写入失败时保留日志（下次还会尝试）；其余情形（含「别人改过、不动」）都已核对完，删掉。
      if (!unresolved) {
        await this.clear(journal);
      }
    }
    return restored;
  }

  /**
   * 列出残留日志（相对路径）。
   * @returns 日志相对路径列表；目录不存在时为空。
   */
  private async journals(): Promise<readonly string[]> {
    try {
      const names = await readdir(resolve(this.root, PatchedFileJournal.DIR));
      return names
        .filter((name) => name.endsWith('.json'))
        .map((name) => `${PatchedFileJournal.DIR}/${name}`);
    } catch {
      return [];
    }
  }

  /**
   * 读取并做形状校验的日志条目。
   * @param journal 日志相对路径。
   * @returns 条目列表；不可解析/形状非法时 undefined（保留文件、只告警）。
   */
  private async entriesOf(journal: string): Promise<readonly PatchedFileJournalEntry[] | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(resolve(this.root, journal), 'utf8'));
      if (parsed === null || typeof parsed !== 'object') {
        return undefined;
      }
      const entries: unknown = (parsed as { entries?: unknown }).entries;
      if (!Array.isArray(entries)) {
        return undefined;
      }
      const out: PatchedFileJournalEntry[] = [];
      for (const entry of entries) {
        if (PatchedFileJournal.isEntry(entry)) {
          out.push(entry);
        }
      }
      return out;
    } catch (error) {
      log.warn('tool.patch_candidates.journal.unreadable', {
        journal,
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
  }

  /**
   * 还原一条目标记录。只在「当前内容正是候选写入的内容」时动手。
   * @param entry 日志条目。
   * @returns 已还原 / 无需处理 / 写入出错。
   */
  private async restoreEntry(entry: PatchedFileJournalEntry): Promise<'restored' | 'skipped' | 'error'> {
    if (!new WorkspaceGuard(this.root).isInside(entry.target)) {
      log.warn('tool.patch_candidates.journal.outside', { target: entry.target });
      return 'skipped';
    }
    const absolute = resolve(this.root, entry.target);
    const raw = await this.readOrUndefined(absolute);
    const current = raw === undefined ? undefined : TextBom.strip(raw);
    if (current !== entry.patched) {
      // 内容既不是候选写入的、也不是原文：别人改过（或已恢复），绝不再碰。
      return 'skipped';
    }
    try {
      if (entry.original === null) {
        await this.writer.remove(absolute);
      } else {
        const content = raw !== undefined && TextBom.has(raw) ? TextBom.prepend(entry.original) : entry.original;
        await this.writer.write(absolute, content, { preserveMode: true });
      }
      log.warn('tool.patch_candidates.journal.recovered', { target: entry.target });
      return 'restored';
    } catch (error) {
      log.warn('tool.patch_candidates.journal.restore_failed', {
        target: entry.target,
        error: ErrorMessage.of(error),
      });
      return 'error';
    }
  }

  /**
   * 读取文件内容；不存在返回 undefined，其它错误按 undefined 处理（调用方只做比对）。
   * @param absolute 绝对路径。
   * @returns 内容或 undefined。
   */
  private async readOrUndefined(absolute: string): Promise<string | undefined> {
    try {
      return await readFile(absolute, 'utf8');
    } catch {
      return undefined;
    }
  }

  /**
   * 形状守卫：目标为非空字符串、original 为字符串或 null、patched 为字符串。
   * @param value 待判值。
   * @returns 合法时为 true。
   */
  private static isEntry(value: unknown): value is PatchedFileJournalEntry {
    if (value === null || typeof value !== 'object') {
      return false;
    }
    const entry = value as { target?: unknown; original?: unknown; patched?: unknown };
    return (
      typeof entry.target === 'string' &&
      entry.target !== '' &&
      (entry.original === null || typeof entry.original === 'string') &&
      typeof entry.patched === 'string'
    );
  }
}
