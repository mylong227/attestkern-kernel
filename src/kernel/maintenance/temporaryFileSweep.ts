import { lstatSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import type { TmpEntry } from "./tmpSweep/tmpEntry.ts";
import type { TmpSweepOptions } from "./tmpSweep/tmpSweepOptions.ts";
import type { TmpSweepReport } from "./tmpSweep/tmpSweepReport.ts";

export class TemporaryFileSweep {
  public constructor(
    private readonly files: Pick<typeof import('node:fs'), 'lstatSync' | 'readdirSync' | 'rmSync' | 'unlinkSync'>,
    private readonly now: () => number,
    private readonly directory: () => string,
  ) {}

  public run(
    options: TmpSweepOptions,
    select: (
      entries: readonly TmpEntry[], now: number, age: number, prefixes?: readonly string[],
    ) => readonly TmpEntry[],
  ): TmpSweepReport {
    const root = options.tmpDir ?? this.directory();
    const now = options.now ?? this.now();
    const olderThanMs = options.olderThanMs ?? runtimeLimits.defaults().maintenance.tmpOlderThanMs;
    const dryRun = options.dryRun ?? false;
    const entries: TmpEntry[] = [];
    const errors: string[] = [];
    const skipped: string[] = [];
    let names: string[];
    try {
      names = this.files.readdirSync(root);
    } catch (error) {
      errors.push(`无法读取临时目录 ${String(root)}: ${String(error)}`);
      return { scanned: 0, matched: [], removed: 0, skipped, dryRun, errors };
    }
    for (const name of names) {
      const path = join(root, name);
      try {
        const stat = this.files.lstatSync(path);
        if (stat.isSymbolicLink()) {
          skipped.push(path);
          continue;
        }
        entries.push({ name, path, mtimeMs: stat.mtimeMs, directory: stat.isDirectory() });
      } catch {
        // 条目在扫描期间被删/无权限：下一次再处理，不当作错误。
      }
    }
    const matched = select(entries, now, olderThanMs, options.prefixes);
    let removed = 0;
    if (!dryRun) {
      for (const entry of matched) {
        try {
          if (entry.directory) {
            this.files.rmSync(entry.path, { recursive: true, force: true, maxRetries: 3 });
          } else {
            this.files.unlinkSync(entry.path);
          }
          removed += 1;
        } catch (error) {
          // 扫描后条目被别人删掉：目标状态已达成，不算失败，也不让 CLI 非零退出。
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            removed += 1;
            continue;
          }
          skipped.push(entry.path);
          errors.push(`删除失败 ${String(entry.path)}: ${String(error)}`);
        }
      }
    }
    return { scanned: entries.length, matched: matched.map((entry) => entry.path), removed, skipped, dryRun, errors };
  }
}

export const temporaryFileSweep = new TemporaryFileSweep(
  { lstatSync, readdirSync, rmSync, unlinkSync },
  () => Date.now(),
  tmpdir,
);
