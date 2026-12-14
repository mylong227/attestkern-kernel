import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, truncateSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TornTailReport } from "./durableJsonlAppender/tornTailReport.ts";
export type { DurableAppendOptions } from "./durableJsonlAppender/durableAppendOptions.ts";
export type { TornTailReport } from "./durableJsonlAppender/tornTailReport.ts";

import type { DurableAppendOptions } from "./durableJsonlAppender/durableAppendOptions.ts";

/**
 * 追加式账本的唯一写入器（崩溃一致 + 尾行自愈 + 诚读）。
 *
 * ## 为什么需要它（2026-11-12 审计分区四/八）
 *
 * `appendFileSync` 既不 fsync 也不保证行完整：掉电/ENOSPC 半截写入留下无尾换行的残行，
 * 下一行直接粘在残行后拼成坏行（遥测审计链 verify 永久红），或者下次接管时
 * `JSON.parse` 抛错把整条链永久砖死（回执链 adopt/export 无恢复路径）。
 * 同一缺陷类此前只在 `fileLongTermMemory` 被点名修复过——按「第二份手写 = 收敛信号」，
 * 把修法升格为端口级共享约束，全部追加式账本走这里。
 *
 * ## 四条纪律
 *
 * 1. **追加前自愈**：尾字节 ≠ `\n` ⇒ 截断残行并写 tombstone（`{"kind":"torn",…}`），
 *    报告 `bytesLost`；绝不静默粘连，也绝不砖死整链。
 * 2. **写必 fsync**：`appendFileSync(…, { flush: true })`（Node ≥ 22.5）——账本条目
 *    必须「已落盘」才算数（`AtomicFileWriter` doc 的口径：适合审计等掉电后必须仍在的数据）。
 * 3. **读必三分类**：ENOENT ⇒ 空账（真为空）；其它读错误（EBUSY/EPERM/解码）⇒ 上抛。
 *    调用方据此拒写——「读失败当空账」会把瞬态 IO 错误放大成整账清洗。
 * 4. **tombstone 可识别**：消费方（adopt/resume/重放）必须跳过 tombstone 行并如实上报，
 *    不得把它当业务条目解析。
 */
export class DurableJsonlAppender {
  /** tombstone 行的业务类型标记（`kind` 字段值）。 */
  public static readonly TOMBSTONE_KIND = 'torn';

  /** 缺省新文件权限位。 */
  private static readonly DEFAULT_MODE = 0o600;

  /**
   * @param path 账本 JSONL 路径（父目录不存在时自动创建）。
   * @param options 权限位等选项。
   */
  public constructor(
    private readonly path: string,
    private readonly options: DurableAppendOptions = {},
  ) {}

  /**
   * 追加一行（自愈尾行 + fsync）。
   * @param line 内容（**不含**行终止符；追加器统一补 `\n`）。
   * @returns 撕裂尾行修复报告（本条追加之前检测到并修复了残行为 true）。
   * @throws Error 写入/修复失败原样上抛（fail-closed：账本写失败绝不静默）。
   */
  public appendSync(line: string): TornTailReport {
    const report = this.repairTornTailSync();
    DurableJsonlAppender.mkdirIfNeeded(this.path);
    appendFileSync(this.path, `${line}\n`, {
      encoding: 'utf8',
      mode: this.options.mode ?? DurableJsonlAppender.DEFAULT_MODE,
      flush: this.options.flush ?? true,
    });
    return report;
  }

  /**
   * 读取全部行（三分类语义）。
   * @returns 行数组（不含终止符，按文件序）；文件不存在 ⇒ 空数组。
   * @throws Error 非存在类读错误（权限/占用/解码）原样上抛——调用方应拒写而非清账。
   */
  public readSync(): readonly string[] {
    let text: string;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return text.split(/\r?\n/u).filter((line) => line !== '');
  }

  /**
   * 行是否为 tombstone（撕裂尾行改写标记）。
   * @param line 原始行。
   * @returns 是 tombstone 为 true；解析失败或业务类型不符为 false。
   */
  public static isTombstone(line: string): boolean {
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null) return false;
      return (parsed as { readonly kind?: unknown }).kind === DurableJsonlAppender.TOMBSTONE_KIND;
    } catch {
      return false;
    }
  }

  /**
   * 检测并修复撕裂尾行（幂等：完整文件为 no-op）。
   *
   * **读路径前必须调用**：adopt/open/load 的重放先于任何 append——残行如果不先自愈，
   * 会在重放的 JSON.parse 处砖死（2026-11-12 审计 P1 的「永久拒绝启动」路径）。
   * @returns 修复报告。
   */
  public repairSync(): TornTailReport {
    return this.repairTornTailSync();
  }

  /**
   * 内部实现（appendSync 前置防御 + repairSync 共用）。
   * @returns 修复报告。
   */
  private repairTornTailSync(): TornTailReport {
    if (!existsSync(this.path)) {
      return { repaired: false, bytesLost: 0 };
    }
    const info = statSync(this.path);
    if (!info.isFile()) {
      // 路径是目录（或其他非常规文件）：无法按行扫描，也不能 truncate——如实报告未修复，
      // 读路径（load）会以 EISDIR 收敛为 broken（fail-closed），构造器不抛。
      return { repaired: false, bytesLost: 0 };
    }
    const size = info.size;
    if (size === 0) {
      return { repaired: false, bytesLost: 0 };
    }
    const fd = openSync(this.path, 'r');
    let lastNewline = -1;
    try {
      // 从尾部向前扫最后一个 `\n`：**扩展窗口**（首窗 4 KiB，找不到就倍增前扩）——
      // 2026-11-13 二轮审查 P1：固定 4096 窗口在「合法长行被撕裂」时 lastNewline
      // 停在 -1，截断到 0 会把**整本账**销毁（回执 payload / 遥测 metrics / 快照
      // 全技能表都轻松超 4 KiB）。倍增扫到 BOF：只有真无换行的文件才 keep=0。
      let windowBytes = 4096;
      for (;;) {
        const window = Buffer.alloc(Math.min(size, windowBytes));
        const start = size - window.length;
        const read = readSync(fd, window, 0, window.length, start);
        for (let i = read - 1; i >= 0; i -= 1) {
          if (window[i] === 0x0a) {
            lastNewline = start + i;
            break;
          }
        }
        if (lastNewline >= 0 || start <= 0) {
          break; // 找到换行，或已扫到文件头（真·全文件无换行）。
        }
        windowBytes *= 4;
      }
    } finally {
      closeSync(fd);
    }
    if (lastNewline === size - 1) {
      return { repaired: false, bytesLost: 0 }; // 尾字节就是换行：文件完整。
    }
    // 残行（半截写入）：截断到最后一个换行之后（整文件无换行 ⇒ 截断到 0），
    // 再落一条 tombstone 保住「行完整」边界并如实记账。
    const keep = lastNewline + 1;
    truncateSync(this.path, keep);
    DurableJsonlAppender.mkdirIfNeeded(this.path);
    appendFileSync(
      this.path,
      `${JSON.stringify({ kind: DurableJsonlAppender.TOMBSTONE_KIND, at: new Date().toISOString(), bytes: size - keep })}\n`,
      { encoding: 'utf8', mode: this.options.mode ?? DurableJsonlAppender.DEFAULT_MODE, flush: true },
    );
    return { repaired: true, bytesLost: size - keep };
  }

  /** 确保目标文件父目录存在（追加前调用；重复 mkdir 幂等）。 */
  private static mkdirIfNeeded(path: string): void {
    const dir = dirname(path);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
  }
}
