import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { SessionArchiveLayout } from '../adapters/storage/api/archive.ts';
import type { SessionGcOptions } from "./sessionGc/sessionGcOptions.ts";
import { SessionStorageLocation } from './sessionStorageLocation.ts';
import type { SessionGcReport } from "./sessionGc/sessionGcReport.ts";
import type { SessionGroup } from "./sessionGc/sessionGroup.ts";

export class SessionGarbageCollector {
  public constructor(
    private readonly files: Pick<typeof import('node:fs'), 'existsSync' | 'readdirSync' | 'readFileSync' | 'rmSync' | 'statSync'>,
    private readonly now: () => number,
    private readonly defaultDirectory: () => string,
  ) {}

  public run(
    options: SessionGcOptions,
    limits: {
      readonly DEFAULT_KEEP_NEWEST: number;
      readonly DEFAULT_MAX_AGE_MS: number;
      readonly DEFAULT_MAX_BYTES: number;
      readonly MAX_SCAN_BYTES: number;
    },
  ): SessionGcReport {
    const now = options.now ?? this.now();
    const keepNewest = options.keepNewest ?? limits.DEFAULT_KEEP_NEWEST;
    const maxAgeMs = options.maxAgeMs ?? limits.DEFAULT_MAX_AGE_MS;
    const maxBytes = options.maxBytes ?? limits.DEFAULT_MAX_BYTES;
    const dryRun = options.dryRun ?? false;
    const mainDir = options.sessionsDir ?? this.defaultDirectory();
    const archiveDir = SessionArchiveLayout.archiveDirOf(mainDir);

    const dirs = [mainDir, archiveDir];
    const groups = this.collectGroups(dirs);
    const totalBytes = groups.reduce((sum, group) => sum + group.bytes, 0);
    // 保护名单跨目录按时间决定。淘汰时先处理归档，同目录中旧会话优先。
    const kept = new Set([...groups].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, Math.max(0, keepNewest)));
    const ordered = [...groups].sort((a, b) =>
      Number(a.dir !== archiveDir) - Number(b.dir !== archiveDir) || a.mtimeMs - b.mtimeMs,
    );
    const deletedGroups: string[] = [];
    const skipped: string[] = [];
    let freedBytes = 0;
    for (const group of ordered) {
      // 年龄和总量独立触发。归档未超龄时仍要检查主目录。
      if (kept.has(group)) continue;
      const expired = now - group.mtimeMs >= maxAgeMs;
      if (!expired && !(totalBytes - freedBytes > maxBytes)) continue;
      const error = this.deleteGroup(group, dryRun);
      if (error !== undefined) {
        skipped.push(error);
        continue;
      }
      deletedGroups.push(...group.files);
      freedBytes += group.bytes;
    }

    const deletedAttachments = this.sweepOrphanAttachments(dirs, {
      maxScanBytes: limits.MAX_SCAN_BYTES, maxAgeMs, dryRun, now,
    }, skipped);
    return { groupsScanned: groups.length, totalBytes, deletedGroups, deletedAttachments, freedBytes, skipped, dryRun };
  }

  /** 目录不存在或在扫描中消失时留待下一轮。 */
  private names(dir: string): readonly string[] {
    try {
      return this.files.existsSync(dir) ? this.files.readdirSync(dir) : [];
    } catch {
      return [];
    }
  }

  /** 主日志与同名摘要按组计量。 */
  private collectGroups(dirs: readonly string[]): readonly SessionGroup[] {
    const groups: SessionGroup[] = [];
    for (const dir of dirs) {
      for (const name of this.names(dir)) {
        if (!name.endsWith('.jsonl')) continue;
        const files: string[] = [];
        let bytes = 0;
        let mtimeMs = 0;
        for (const candidate of [name, `${name}.summary.json`]) {
          const path = join(dir, candidate);
          try {
            const stat = this.files.statSync(path);
            files.push(path);
            bytes += stat.size;
            mtimeMs = Math.max(mtimeMs, stat.mtimeMs);
          } catch {
            /* sidecar 不存在属正常 */
          }
        }
        // 竞态：readdir 与 stat 之间会话文件被删（目录项已消失）⇒ 该组本轮不可见，
        // 下一轮再处理。稳定文件系统上 `name` 恒可 stat，故这是不可达的防竞态分支。
        /* v8 ignore next 2 */
        if (files.length === 0) continue;
        groups.push({ base: name, dir, files, mtimeMs, bytes });
      }
    }
    return groups;
  }

  /** 先删摘要。主日志保留到最后，任何一步失败后仍可在下一轮发现并重试。 */
  private deleteGroup(group: SessionGroup, dryRun: boolean): string | undefined {
    if (dryRun) return undefined;
    for (const file of [...group.files].reverse()) {
      try {
        this.files.rmSync(file, { force: true });
      } catch (error) {
        return `会话组删除失败 ${String(file)}: ${String(error)}`;
      }
    }
    return undefined;
  }

  /** 仅删除超过保留期且未被存活日志引用的附件，避免误删刚写入的文件。 */
  private sweepOrphanAttachments(
    dirs: readonly string[],
    policy: { readonly maxScanBytes: number; readonly maxAgeMs: number; readonly dryRun: boolean; readonly now: number },
    skipped: string[],
  ): readonly string[] {
    const { maxScanBytes, maxAgeMs, dryRun, now } = policy;
    const attachmentsDirs = dirs.map((dir) => join(dir, 'attachments'));
    const candidates: { path: string; mtimeMs: number }[] = [];
    for (const dir of attachmentsDirs) {
      for (const name of this.names(dir)) {
        const path = join(dir, name);
        try {
          const stat = this.files.statSync(path);
          if (stat.isFile()) candidates.push({ path, mtimeMs: stat.mtimeMs });
          // 竞态：readdir 与 stat 之间附件被别的进程删掉（目录项已消失）——跳过，下一轮再处理。
        } catch {
          /* 扫描期间被删：下一轮再处理 */
        }
      }
    }
    if (candidates.length === 0) return [];

    // 引用集：附件文件名以子串形式出现在任一存活事件文件里即算被引用
    // （内容寻址文件名足够独特，误判面可忽略；子串匹配避免解析 JSON 的成本与容错负担）。
    const referenced = new Set<string>();
    for (const dir of dirs) {
      for (const name of this.names(dir)) {
        if (!name.endsWith('.jsonl')) continue;
        let content: string;
        const sessionFile = join(dir, name);
        try {
          // 读前判限（2026-11-10 内存审计）：会话日志无单文件上限，GB 级文件整读即 OOM。
          // 超限时保守认为它引用了所有候选（不删任何东西）。
          if (this.files.statSync(sessionFile).size > maxScanBytes) {
            for (const candidate of candidates) referenced.add(candidate.path);
            continue;
          }
          content = this.files.readFileSync(sessionFile, 'utf8');
        } catch (error) {
          // 2026-12-12 CR3：读不到 ≠ 没有引用。Windows 上 serve/杀软/索引器持有句柄会让
          // readFileSync 抛 EBUSY/EPERM，而被锁的会话日志**仍然存活**并可能引用着候选附件；
          // 只有「文件确实已不存在」（ENOENT）才能安全地当作无引用。其余失败一律按
          // 「引用了全部候选」处理——宁可少删，不可错删（附件是 content-addressed 的唯一副本）。
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            for (const candidate of candidates) referenced.add(candidate.path);
          }
          continue;
        }
        for (const candidate of candidates) {
          if (referenced.has(candidate.path)) continue;
          const base = basename(candidate.path);
          if (content.includes(base)) referenced.add(candidate.path);
        }
      }
    }

    const deleted: string[] = [];
    for (const candidate of candidates) {
      if (referenced.has(candidate.path)) continue;
      if (now - candidate.mtimeMs < maxAgeMs) continue;
      if (!dryRun) {
        try {
          this.files.rmSync(candidate.path, { force: true });
          // 集成：Windows 下被杀软/serve 临时持有会 EBUSY/EPERM——单条失败进 skipped，
          // 不让 GC 崩；下一轮再试（与组删除同口径）。
          /* v8 ignore next 4 */
        } catch (error) {
          skipped.push(`附件删除失败 ${String(candidate.path)}: ${String(error)}`);
          continue;
        }
      }
      deleted.push(candidate.path);
    }
    return deleted;
  }
}

export const sessionGarbageCollector = new SessionGarbageCollector(
  { existsSync, readdirSync, readFileSync, rmSync, statSync },
  () => Date.now(),
  () => SessionStorageLocation.defaultDir(),
);
