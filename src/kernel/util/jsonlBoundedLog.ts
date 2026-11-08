/**
 * 有界 JSONL 记录文件（读/写/原子替换的唯一实现）。
 *
 * 2026-11-07 审计 P2：`FailureReflectionStore` / `ProcessRewardStore` /
 * `WorkflowMemoryStore` 各自复制了一份「读全文→逐行 JSON.parse→坏行跳过→写 tmp→rename」
 * 的逻辑（连 0600 与尾换行细节都各写一遍）。坏行容错与原子写是安全/可靠性口径，
 * 有第二份就必然漂移，故收敛到这里。
 *
 * 语义：
 * - **读**：文件不存在 / 不可读 ⇒ 空数组（增强数据，不阻断主流程）；坏行**跳过**
 *   （手工编辑或半截写都可能留下坏行，但不能因此丢光整份历史）；
 * - **写**（2026-11-08 审计 P1）：收敛到共享 `AtomicFileWriter`——唯一临时文件 +
 *   Windows EPERM 重试；空列表写空文件（不再写一个孤立换行）；文件权限恒 0600；
 * - **有界**：`maxEntries` 由调用方给定，`append` 自动裁掉最旧记录。
 */
import { readFile } from 'node:fs/promises';
import { AtomicFileWriter } from './concurrency/atomicFileWriter.ts';

export class JsonlBoundedLog<T> {
  /**
   * @param path 记录文件路径。
   * @param maxEntries 最多保留条数（至少 1）。
   * @param isEntry 运行期形状守卫（外部/手工编辑内容一律先过它）。
   */
  public constructor(
    private readonly path: string,
    private readonly maxEntries: number,
    private readonly isEntry: (value: unknown) => value is T,
  ) {}

  /**
   * 读取全部合法记录（坏行跳过，不回传原始文本）。
   * @returns 记录数组（文件顺序）。
   */
  public async read(): Promise<readonly T[]> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch {
      return [];
    }
    const out: T[] = [];
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue;
      try {
        const row: unknown = JSON.parse(line);
        if (this.isEntry(row)) out.push(row);
      } catch {
        // 坏行跳过：这是增强数据，不是主状态。
      }
    }
    return out;
  }

  /**
   * 原子覆盖写入（自动应用条数上限）。
   * @param entries 记录（超出上限时保留最后 maxEntries 条）。
   * @returns 无返回值。
   */
  public async write(entries: readonly T[]): Promise<void> {
    const kept = entries.slice(-this.maxEntries);
    const body = kept.map((entry) => JSON.stringify(entry)).join('\n');
    // 2026-11-08 审计 P1：固定 `<path>.tmp` 会被并发写者互相截断；共享写入器用唯一
    // 临时名并重试 Windows EPERM。显式 mode 保持旧实现的「新文件恒 0600」口径。
    await AtomicFileWriter.write(this.path, kept.length === 0 ? '' : `${body}\n`, {
      mode: 0o600,
      preserveMode: false,
    });
  }
}
