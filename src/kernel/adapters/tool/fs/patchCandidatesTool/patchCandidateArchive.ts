import { resolve } from 'node:path';
import { ErrorMessage } from '../../../../../foundation/errorMessage.ts';
import { AtomicFileWriter } from '../../../../util/api/fileAccess.ts';
import { log } from '../../../../util/api/logging.ts';
import type { Candidate } from './candidate.ts';
import type { CandidateRun } from './candidateRun.ts';
import { FileContentLedger } from '../fileContentLedger.ts';
import type { FileWriteLease } from '../workspaceFileCoordinator.ts';

/** 多候选补丁的留档与原文判定（恢复窗口内的被改内容，附提示文案）。 */
export class PatchCandidateArchive {
  /** 留档目录（工作区内、通常被 gitignore；文件名 = 目标 + 候选序号 + 内容摘要；不自动回收）。 */
  private static readonly ARCHIVE_DIR = '.attestkern/patch-candidates/';

  /**
   * 留档提示（验证期间目标被改动过的候选：恢复前的内容留在哪里）与恢复日志提示。
   *
   * @param runs 候选运行结果。
   * @returns 追加到结果的说明（没有留档/未完成恢复时为空串）。
   */
  public static note(runs: readonly CandidateRun[]): string {
    const archived = runs.flatMap((run) => run.archived ?? []);
    const journals = [
      ...new Set(
        runs
          .filter((run) => (run.restoreFailures ?? []).length > 0 && run.journal !== undefined)
          .map((run) => run.journal as string),
      ),
    ];
    const archivedNote =
      archived.length === 0
        ? ''
        : `\n注意：验证期间目标被改动，恢复前的内容已留档到 ${archived.join('、')}`;
    const journalNote =
      journals.length === 0
        ? ''
        : `\n注意：恢复未完成，原内容已留在 ${journals.join('、')}（下次调用 patch_candidates 会自动还原）`;
    return archivedNote + journalNote;
  }

  /** 目标当前内容是否就是候选基于的原文（新建文件的原文为 undefined）。 */
  public static isOriginal(candidate: Candidate, target: string, current: string | undefined): boolean {
    return current === candidate.originals.get(target);
  }

  /**
   * 窗口内目标被改过（既不是原文、也不是本候选写入的内容）⇒ 把当前内容留档并返回路径。
   *
   * 读取/留档失败只告警并返回 undefined：留档是附带保护，不能挡住随后的恢复。已有文件在
   * 窗口内被删除时没有内容可留档，但同样记一条告警——它会被随后的恢复「复活」，不该静默。
   * @param root 工作区根。
   * @param candidate 候选。
   * @param target 目标相对路径与写租约。
   * @returns 留档路径（相对工作区根）；未改动或留档失败时为 undefined。
   */
  public async archiveIfTouched(
    root: string,
    candidate: Candidate,
    target: { readonly name: string; readonly lease: FileWriteLease },
  ): Promise<string | undefined> {
    try {
      const current = await target.lease.read();
      if (current === undefined) {
        if (!PatchCandidateArchive.isOriginal(candidate, target.name, undefined)) {
          log.warn('tool.patch_candidates.restore.deleted', { target: target.name });
        }
        return undefined;
      }
      if (PatchCandidateArchive.isOriginal(candidate, target.name, current) || current === candidate.outputs.get(target.name)) return undefined;
      const digest = FileContentLedger.shortHash(FileContentLedger.hashOf(current));
      const archive = `${PatchCandidateArchive.ARCHIVE_DIR}${target.name}.${String(candidate.index)}.${digest}.bak`;
      await AtomicFileWriter.write(resolve(root, archive), current, { preserveMode: false });
      log.warn('tool.patch_candidates.restore.archived', { target: target.name, archive });
      return archive;
    } catch (error) {
      log.warn('tool.patch_candidates.restore.archive_failed', {
        target: target.name,
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
  }
}
