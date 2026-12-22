/**
 * 会话存档保留策略（GC）（2026-10-26，「彻底解决磁盘爆炸」的会话侧收口）。
 *
 * ## 为什么必须有它（实测数据）
 *
 * 会话存档在 `~/.attestkern/sessions`（归属根见 `AttestHome`）**只增不减**：本机 879 个会话、
 * 13 MB 只是当前值——每张截图附件外置成 `attachments/<sha256>.png`（几十 KB～几 MB），
 * 长会话 JSONL 动辄几 MB，没有保留策略的目录只有两个结局：被用户手删（历史丢了）或撑爆盘
 * （本轮 C 盘爆炸的会话侧形态）。
 *
 * ## 策略（三条，全部可注入以便判据）
 *
 * 1. **keepNewest 保护**：最新的 N 个会话组（缺省 50）无论多老、总量多大都**绝不删**——
 *    正在进行的会话一定是其中之一，这条是"自动 GC 不误伤"的主保险；
 * 2. **年龄淘汰**：超过 maxAgeMs（缺省 90 天）且不在保护名单的会话组删除；
 * 3. **总量封顶**：main + archive 总字节超过 maxBytes（缺省 4 GiB）时，从最老开始删
 *    （保护名单之外的），直到回落到上限内。
 *
 * **归档目录优先删除**：`archive/` 是冷存储（`SessionArchiveLayout` 的口径），同样的年龄下
 * 先删冷的、后删热的，让"最近还在用"的会话多活最久。
 *
 * ## 附件（content-addressed）只能按引用集删
 *
 * `attachments/<sha256>.<ext>` 是跨会话共享的内容寻址文件，无法按会话分组归属。判定口径：
 * 读**删除后仍存活的**全部 `.jsonl`，收集其中出现的附件文件名（引用形态是事件里的
 * `path`，内容寻址 ⇒ 子串匹配文件名即判定），未引用且超龄的删。引用扫描在读侧，
 * serve 并发写同一个文件最多让一帧引用漏扫——**年龄阈值（同 maxAgeMs）兜住这条竞态**：
 * 刚写完附件、还没落盘引用它的会话文件远 younger than 90 天，不会被当孤儿。
 *
 * ## 删除失败的语义
 *
 * Windows 下 serve 正持有的会话文件删除会 EBUSY/EPERM——**逐组 try/catch 进 skipped**，
 * 绝不让 GC 让 serve 起不来；被锁的组下一次 GC 再试。dry-run 全程不删，报告里给"将会删除"清单。
 */
import { sessionGarbageCollector } from './sessionGarbageCollector.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import type { SessionGcOptions } from "./sessionGc/sessionGcOptions.ts";
export type { SessionGcOptions } from "./sessionGc/sessionGcOptions.ts";
export type { SessionGcReport } from "./sessionGc/sessionGcReport.ts";

import type { SessionGcReport } from "./sessionGc/sessionGcReport.ts";

/** 会话存档 GC（纯逻辑 + 受限 IO；serve 启动 / 周期维护 / `gc` 命令共用）。 */
export class SessionGc {
  /**
   * 扫描附件引用时单份会话日志的字节上限（64 MiB；2026-11-10 内存审计）。
   * 超限文件不整读，而是保守视为「引用了全部候选」（宁可少删，不可误删）。
   */
  public static readonly MAX_SCAN_BYTES = 64 * 1024 * 1024;
  /**
   * 缺省 keepNewest（`defaults/limits.json` 的 `maintenance.keepNewest`，出厂 50）。
   *
   * 2026-10-30 起不再写死在代码里：保留策略属**运维旋钮**（`limits.maintenance` 可覆盖；
   * `ATTESTKERN_GC_KEEP` 仍按旧语义生效）。
   */
  public static readonly DEFAULT_KEEP_NEWEST = runtimeLimits.defaults().maintenance.keepNewest;
  /** 缺省年龄阈值（`maintenance.maxAgeDays`，出厂 90 天）。 */
  public static readonly DEFAULT_MAX_AGE_MS =
    runtimeLimits.defaults().maintenance.maxAgeDays * 24 * 60 * 60 * 1000;
  /** 缺省总量上限（`maintenance.maxBytes`，出厂 4 GiB）。 */
  public static readonly DEFAULT_MAX_BYTES = runtimeLimits.defaults().maintenance.maxBytes;

  /**
   * 扫描并按保留策略删除。
   * @param options 目录/策略/dry-run/时钟。
   * @returns 报告。
   */
  public static run(options: SessionGcOptions = {}): SessionGcReport {
    return sessionGarbageCollector.run(options, SessionGc);
  }
}
