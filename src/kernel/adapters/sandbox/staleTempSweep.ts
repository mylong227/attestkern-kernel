import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Dirent } from 'node:fs';

import type { StaleTempSweepOptions } from "./staleTempSweep/staleTempSweepOptions.ts";
export type { StaleTempSweepOptions } from "./staleTempSweep/staleTempSweepOptions.ts";

/**
 * 沙箱临时工件构造期清扫（2026-12-12 CR R4/p22-5）。
 *
 * 进程被强杀 / 断电后 `wrapCommand` 的临时工件会残留；本类在沙箱构造期做一次
 * **best-effort** 清扫：只按前缀 + mtime 判定，超出候选上限即停，任何错误都吞掉
 * （卫生措施，不是安全边界——工件本身已 0600 / 不可预测）。
 *
 * 两个后端（windows-native、seatbelt）共用本类，避免各写一份 readdir/stat/rm 组合。
 */
export class StaleTempSweep {
  private readonly files: Pick<typeof import('node:fs'), 'readdirSync' | 'rmSync' | 'statSync'>;
  private readonly now: () => number;

  public constructor(files: StaleTempSweep['files'], now: () => number) {
    this.files = files;
    this.now = now;
  }

  /**
   * 执行一次清扫。
   * @param options 目录、前缀、年龄阈值、候选上限与类型。
   * @returns 无返回值（失败静默）。
   */
  public sweep(options: StaleTempSweepOptions): void {
    let entries: readonly Dirent[];
    try {
      entries = this.files.readdirSync(options.root, { withFileTypes: true });
    } catch {
      return;
    }
    const matchKind = (entry: Dirent): boolean =>
      options.kind === 'directory' ? entry.isDirectory() : entry.isFile();
    const candidates = entries
      .filter((entry) => matchKind(entry) && entry.name.startsWith(options.prefix))
      .slice(0, options.limit);
    const now = this.now();
    for (const entry of candidates) {
      const path = join(options.root, entry.name);
      try {
        if (now - this.files.statSync(path).mtimeMs <= options.ageMs) {
          continue;
        }
        this.files.rmSync(path, { recursive: options.kind === 'directory', force: true });
      } catch {
        // 并发实例可能已删除/仍在使用该工件：清扫失败不影响本实例的隔离语义。
      }
    }
  }
}

export const staleTempSweep = new StaleTempSweep({ readdirSync, rmSync, statSync }, () => Date.now());
