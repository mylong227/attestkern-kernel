/**
 * 有界 JSONL 记录文件（读/写/原子替换的唯一实现）。
 *
 * 2026-11-07 审计 P2：`FailureReflectionStore` / `ProcessRewardStore` /
 * `WorkflowMemoryStore` 各自复制了一份「读全文→逐行 JSON.parse→坏行跳过→写 tmp→rename」
 * 的逻辑（连 0600 与尾换行细节都各写一遍）。坏行容错与原子写是安全/可靠性口径，
 * 有第二份就必然漂移，故收敛到这里。
 *
 * 语义：
 * - **读（2026-11-12 审计 P1 三分类）**：文件不存在 ⇒ 空数组（真为空）；**其它读错误
 *   （EBUSY/EPERM 等）⇒ 上抛**——「读失败当空账」会把瞬态 IO 错误放大成整账清洗
 *   （下一次写入用半份历史原子覆盖掉全部旧账）；坏行**跳过**（手工编辑或半截写都可能
 *   留下坏行，但不能因此丢光整份历史）；
 * - **写**（2026-11-08 审计 P1）：收敛到共享 `AtomicFileWriter`——唯一临时文件 +
 *   Windows EPERM 重试；空列表写空文件（不再写一个孤立换行）；文件权限恒 0600；
 * - **有界**：`maxEntries` 由调用方给定，`append` 自动裁掉最旧记录；
 *   构造即校验（fail-closed）：`maxEntries: 0` 会经 `slice(-0)` 变成无界（2026-11-12 审计）；
 * - **串行（2026-11-12 审计 P1）**：实例内 `mutate`/`appendEntry` 排队执行——
 *   两个并发读-改-写都在对方 rename 前完成 read 时，后写者覆盖前写者（样本静默丢失）。
 */
import { readFile } from 'node:fs/promises';
import { AtomicFileWriter } from './concurrency/atomicFileWriter.ts';

export class JsonlBoundedLog<T> {
  /**
   * @param path 记录文件路径。
   * @param maxEntries 最多保留条数（必须 ≥ 1 的整数，否则 RangeError）。
   * @param isEntry 运行期形状守卫（外部/手工编辑内容一律先过它）。
   */
  public constructor(
    private readonly path: string,
    private readonly maxEntries: number,
    private readonly isEntry: (value: unknown) => value is T,
  ) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError(`JsonlBoundedLog maxEntries must be an integer >= 1, got ${String(maxEntries)}`);
    }
  }

  /**
   * 读取全部合法记录（坏行跳过，不回传原始文本）。
   * @returns 记录数组（文件顺序）。
   * @throws Error 非「文件不存在」的读错误原样上抛（调用方应拒写，不得当空账覆盖）。
   */
  public async read(): Promise<readonly T[]> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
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

  /**
   * 追加一条（实例级串行读-改-写：排队读取 → 追加 → 裁剪 → 原子覆盖）。
   * @param entry 新条目。
   * @returns 无返回值。
   */
  public async appendEntry(entry: T): Promise<void> {
    await this.mutate(async (entries) => [...entries, entry]);
  }

  /**
   * 在实例级写队列里独占执行读-改-写（并发调用互不交错，杜绝后写覆盖前写）。
   * @param next 接收当前条目，返回替换后的完整条目列表（写入前自动裁剪）。
   * @returns 无返回值。
   */
  public async mutate(next: (entries: readonly T[]) => Promise<readonly T[]>): Promise<void> {
    const run = this.queue.then(async () => {
      await this.write(await next(await this.read()));
    });
    // 队尾前移：失败的 mutation 不能堵死队列（错误由调用方接住）。
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  /** 写队列队尾（可赋值：mutation 完成后前移）。 */
  private queue: Promise<unknown> = Promise.resolve();
}
