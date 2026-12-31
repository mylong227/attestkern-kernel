import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { mkdir, open, readdir, readFile, stat, truncate } from 'node:fs/promises';
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { AsyncFileLock, FileSessionLease } from '../../util/api/locks.ts';
import { atomicFileWriter } from '../../util/api/fileAccess.ts';
import { DurableJsonlAppender } from '../../util/api/jsonl.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { log } from '../../util/api/logging.ts';
import { SessionArchiveLayout } from './sessionArchiveLayout.ts';
import { SessionEventValidator } from './sessionEventValidator.ts';
import { SessionFileCodec } from './sessionFileCodec.ts';
import { SessionSummaryBuilder } from './sessionSummaryBuilder.ts';
import { SessionSummarySidecar } from './sessionSummarySidecar.ts';
import { SessionAttachmentSpiller } from './sessionAttachmentSpiller.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** JSONL 文件存储适配器：每个会话一个 .jsonl 文件（可观测、可回放）。 */
export class JsonlStorage implements StoragePort {
  /**
   * `load` 自愈撕裂尾行时的抢锁等待上限（毫秒）。
   *
   * 读路径不能为一个坏尾行挂住 30 秒（`AsyncFileLock.run` 的缺省等待）；正常追加一批
   * 事件只需毫秒级，1.5s 足够等到写者释放，仍等不到就 fail-closed 交给调用方重试。
   */
  private static readonly LOAD_REPAIR_LOCK_WAIT_MS = 1_500;

  public withSessionLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    return this.withWriteLock(sessionId, async () => operation());
  }
  public reserveCreation(sessionId: string, onLost?: () => void): Promise<() => void> {
    return this.lease.reserveCreation(sessionId, onLost);
  }
  /** 存储适配器名称（标识此 JSONL 文件存储实现）。 */
  public readonly name = 'jsonl';
  public readonly atomicAppend = true;
  /** 存储目录位置（每个会话一个 `.jsonl` 文件）。 */
  public readonly location: string;

  /** 大附件外置器：落盘副本只留 path，读回时由 ContextAssembler 水合。 */
  private readonly spiller: SessionAttachmentSpiller;
  private readonly archives = new SessionArchiveLayout();
  private readonly summaries = new SessionSummarySidecar();
  private readonly lease = new FileSessionLease((id) => this.fileOf(id));

  private readonly written = new Map<string, { count: number; version: string; digest: string }>();

  public constructor(
    /** 存储根目录（自动创建；每个会话写一个 `<sessionId>.jsonl`）。 */
    private readonly directory: string,
  ) {
    this.location = directory;
    this.spiller = new SessionAttachmentSpiller(directory);
  }

  /**
   * 保存会话事件（整文件覆盖写，但**原子**：共享 `AtomicFileWriter` 写唯一临时文件再 `rename`）。
   *
   * 为什么必须原子（审计 §1.7）：整文件 `writeFile` 覆盖到一半崩溃/断电，会留下**半截文件**——
   * 下一次 `load` 要么解析失败、要么（更糟）读到一个看似完整却缺尾的历史，而调用方无从分辨。
   * `rename` 在同一目录内是原子的：读方要么看到旧的完整文件，要么看到新的完整文件。
   * 代价是一次额外写与 rename，对「每回合数百次」的落盘频率可忽略。
   *
   * 2026-11-08 审计 P1：收敛到共享写入器——旧实现固定 `<file>.tmp`，两个 `save` 并发时
   * 会互相截断同一个临时文件；共享实现用唯一临时名，并带 Windows EPERM 重试与失败清理。
   * @param sessionId 会话标识（决定目标文件名）。
   * @param events 完整事件列表（末尾补换行）。
   * @returns 无返回值。
   */
  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    const text = await this.serialize(sessionId, events);
    await this.withWriteLock(sessionId, async (file, guard) => {
      await atomicFileWriter.write(file, text, { mode: 0o600, beforeRenameAttempt: guard });
      this.remember(sessionId, await stat(file), { count: events.length, digest: createHash('sha256').update(text).digest('hex') });
      await this.writeSummary(sessionId, events);
    });
  }

  /**
   * 写旁路摘要（`<session>.jsonl.summary.json`；失败只告警）。
   *
   * 应用侧 `sessionScanCache` 会读它加速会话列表；因此这不是内核内部死通道。
   * @param sessionId 会话标识。
   * @param events 该会话完整事件列表。
   * @returns 无返回值（失败静默）。
   */
  public async writeSummary(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    const file = this.fileOf(sessionId);
    try {
      const info = await stat(file);
      const summary = SessionSummaryBuilder.fromEvents(events);
      const ok = await this.summaries.writeSessionSummary(file, info.size, summary);
      if (!ok) log.warn('storage.summary.write.failed', { sessionId, file });
    } catch (error) {
      // 旁路是优化：文件不存在/被归档/权限问题都不影响主流程。
      log.warn('storage.summary.write.failed', {
        sessionId,
        file,
        error: ErrorMessage.of(error),
      });
    }
  }

  /**
   * 加载会话事件。
   *
   * **坏行不再导致「静默空历史」**（审计 §1.7）：原实现把整文件 `JSON.parse` 放在同一个 try 里，
   * 一行非法 JSON 就让 `load` 落到 `catch` 返回 `[]`——调用方无法区分「没有历史」与「历史读不出来」，
   * 表现为会话回放/续跑**悄悄丢光全部上下文**。现改为：
   *  - 文件不存在 ⇒ 空数组（正常的「无历史」）；
   *  - 其它读取错误 ⇒ warn + 空数组（不抛错，保持原契约，但**不再无声**）；
   *  - 尾行被撕裂（最后一字节不是换行）⇒ **锁内自愈**（截断残行 + 落 tombstone 后重读），
   *    拿不到修复锁则 fail-closed 抛 `STORAGE_CORRUPT` 并给出可行动文案（不把残行当历史返回）；
   *  - 文件**中间**的坏行仍是 `STORAGE_CORRUPT`（不把缺了一段的历史当完整历史续跑）。
   * @param sessionId 会话标识。
   * @returns 成功解析出的事件列表（按文件行序）；文件缺失时为空数组。
   */
  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    // 归档冷存储：主目录找不到时读 `archive/` 里的副本（否则「打开归档会话」会得到空历史，
    // 看起来像历史丢了 —— 比报错更糟）。找不到时退回主目录路径，交由下面的 ENOENT 分支处理。
    const file = this.archives.find(this.directory, sessionId) ?? this.fileOf(sessionId);
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, '会话存档不可读取', { cause: err });
      }
      return [];
    }
    if (JsonlStorage.isTornTail(content)) {
      // 锁外只读判定命中撕裂 ⇒ 再进锁修复；修复失败（拿不到锁）时**不得**用残行继续解析。
      content = await this.repairTornTail(sessionId, file);
    }
    return this.parseLines(content);
  }

  /**
   * 文本是否以「无换行的尾行」收尾（唯一可自愈的撕裂形态）。
   * @param content 文件全文。
   * @returns 非空且最后一字节不是换行时为 true。
   */
  private static isTornTail(content: string): boolean {
    return content !== '' && !content.endsWith('\n');
  }

  /**
   * 锁内修复撕裂尾行（截断到最后一个换行 + 落 tombstone），返回修复后的全文。
   *
   * 拿不到锁说明另一个写者正持有该会话：此时**不得**用内存里的残行继续解析（那会把半截
   * JSON 当历史、丢掉自愈时机），也不得静默返回空历史——fail-closed 并给出可行动文案。
   * @param sessionId 会话标识（日志字段）。
   * @param file 存档路径（主目录或归档副本）。
   * @returns 修复后的全文（锁内重读，另一写者若已修复则原样返回）。
   */
  private async repairTornTail(sessionId: string, file: string): Promise<string> {
    const lock = new AsyncFileLock(file, { waitMs: JsonlStorage.LOAD_REPAIR_LOCK_WAIT_MS });
    if (!(await lock.acquire())) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT,
        `会话存档尾行被撕裂（最后一字节不是换行），且 ${String(JsonlStorage.LOAD_REPAIR_LOCK_WAIT_MS)}ms 内拿不到修复锁：${file}` +
          `；另一个进程/会话很可能正在写该存档。请等它结束后重试加载（不要手工拼接或删除该行）`,
      );
    }
    try {
      const latest = await readFile(file, 'utf8');
      if (!JsonlStorage.isTornTail(latest)) {
        return latest;
      }
      const report = new DurableJsonlAppender(file).repairSync();
      log.warn('storage.jsonl.torn_tail.repaired', {
        sessionId,
        file,
        bytesLost: report.bytesLost,
        repaired: report.repaired,
      });
      return await readFile(file, 'utf8');
    } catch (err) {
      if (err instanceof AttestError) throw err;
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '会话存档在尾行自愈后不可读取', { cause: err });
    } finally {
      lock.release();
    }
  }

  /**
   * 仅当前缀一致时追加事件（锁内先自愈撕裂尾行，再校验前缀）。
   *
   * 自愈只截断「无换行收尾的残行」并落 tombstone；完好历史一行不丢。上一次追加只写完若干
   * **完整**行时，采纳已落盘前缀并从下一条继续（不重写、不重复）。前缀与调用方历史不符时
   * fail-closed（`INTERNAL_ERROR`），短写则先回滚到写前长度再抛 `STORAGE_CORRUPT`。
   * @param sessionId 会话标识。
   * @param events 调用方完整事件历史。
   * @param fromCount 调用方认为已落盘的条数。
   * @returns 无返回值。
   */
  public async append(
    sessionId: string,
    events: readonly SessionEvent[],
    fromCount: number,
  ): Promise<void> {
    if (!Number.isSafeInteger(fromCount) || fromCount < 0 || events.length < fromCount) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'JSONL 追加的前缀条数无效');
    }
    const tail = events.slice(fromCount);
    const text = tail.length === 0 ? '' : await this.serialize(sessionId, tail);
    await this.withWriteLock(sessionId, async (file, guard) => {
      // 追加前**锁内**自愈撕裂尾行（2026-12-12 CR5 P1）：上一次追加崩溃/短写留下的无换行
      // 残行若不自愈，前缀校验会把它当历史解析（STORAGE_CORRUPT）或粘在新事件前形成坏行，
      // 该会话从此既不可读也不可追加。自愈只截断残行并落 tombstone，完好历史一行不丢。
      const repaired = new DurableJsonlAppender(file).repairSync();
      if (repaired.repaired) {
        log.warn('storage.jsonl.torn_tail.repaired', {
          sessionId,
          file,
          bytesLost: repaired.bytesLost,
          repaired: true,
        });
      }
      let closed = false;
      const handle = await open(file, 'a+', 0o600);
      try {
        const before = await handle.stat();
        const read = (): Promise<string> => handle.readFile('utf8');
        const { effectiveFrom, hash } = await this.resolveAppendFrom(sessionId, before, read, fromCount, events);
        // 自愈可能保住了上一次追加的若干**完整**行：此时从实际落盘条数继续，绝不重写已落盘历史。
        const pending = effectiveFrom === fromCount
          ? text
          : effectiveFrom >= events.length
            ? ''
            : await this.serialize(sessionId, events.slice(effectiveFrom));
        if (pending !== '') {
          guard();
          const result = await handle.write(pending, null, 'utf8');
          // 短写只在磁盘/网络盘异常或中断时出现（Node 的 FileHandle.write 正常必写满）。
          // 2026-12-12 CR5：用**路径级** truncate（先关句柄）回滚——append 模式的句柄在 Windows 上
          // `ftruncate` 会 EPERM，旧写法会把「短写」变成 EPERM 原样上抛、且半截行留在盘上。
          if (result.bytesWritten !== Buffer.byteLength(pending, 'utf8')) {
            await handle.close();
            closed = true;
            await truncate(file, before.size);
            throw new AttestError(ErrorCode.STORAGE_CORRUPT, 'JSONL 事件未完整写入（已回滚到写入前长度）');
          }
        }
        this.remember(sessionId, await handle.stat(), { count: events.length, digest: hash.update(pending).digest('hex') });
      } finally {
        if (!closed) await handle.close();
      }
    });
  }

  private async withWriteLock<T>(
    sessionId: string, write: (file: string, guard: () => void) => Promise<T>,
  ): Promise<T> {
    await mkdir(this.directory, { recursive: true });
    const file = this.fileOf(sessionId);
    return AsyncFileLock.run(file, async (guard) => {
      this.archives.ensureMain(this.directory, sessionId);
      return write(file, guard);
    });
  }

  public persistedView(sessionId: string, events: readonly SessionEvent[]): Promise<readonly SessionEvent[]> {
    return Promise.all(events.map((event) => this.spiller.sanitize(sessionId, event)));
  }

  private async serialize(sessionId: string, events: readonly SessionEvent[]): Promise<string> {
    const sanitized = await this.persistedView(sessionId, events);
    return sanitized.map((event) => JSON.stringify(event)).join('\n') + '\n';
  }

  /**
   * 校验已存前缀并返回「本次应从第几条事件继续追加」。
   *
   * 三种结果：
   *  - 已存条数 === `fromCount` 且完整事件前缀一致 ⇒ 原样从 `fromCount` 追加；
   *  - 已存条数 **多于** `fromCount` 且整段是调用方历史的**前缀** ⇒ 采纳已落盘条数
   *    （上一次追加只写完了若干完整行就崩溃/短写；重复写会造出重复事件）；
   *  - 其它 ⇒ `INTERNAL_ERROR` 前缀不符（fail-closed：绝不覆盖别人的历史）。
   * @param sessionId 会话标识（内存版本缓存键）。
   * @param info 追加前文件状态（版本快路径）。
   * @param read 读取全文（同一写句柄，避免另开句柄读到半截）。
   * @param fromCount 调用方认为已落盘的条数。
   * @param events 调用方完整事件历史。
   * @returns 本次追加的起始条数。
   */
  private async resolveAppendFrom(
    sessionId: string, info: Stats, read: () => Promise<string>,
    fromCount: number, events: readonly SessionEvent[],
  ) {
    const known = this.written.get(sessionId);
    if (known?.version === JsonlStorage.versionOf(info) && known.count === fromCount) {
      const hash = createHash('sha256');
      for (let index = 0; index < fromCount; index++) hash.update(JSON.stringify(events[index])).update('\n');
      if (known.digest === hash.copy().digest('hex')) return { effectiveFrom: fromCount, hash };
    }
    const content = await read();
    if (JsonlStorage.isTornTail(content)) {
      // 锁内修复后又出现无换行尾（另一写者绕过锁）：拒绝在撕裂存档上继续追加。
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, 'JSONL 存档尾行被撕裂，拒绝在其上继续追加');
    }
    const existing = this.parseLines(content);
    if (existing.length >= fromCount && SessionEventValidator.prefixRelation(events, existing) === 'prefix') {
      const prefix = { effectiveFrom: existing.length, hash: createHash('sha256').update(content) };
      if (existing.length === fromCount) return prefix;
      log.warn('storage.jsonl.append.adopted_stored_prefix', {
        sessionId,
        fromCount,
        storedCount: existing.length,
      });
      return prefix;
    }
    throw new AttestError(ErrorCode.INTERNAL_ERROR, 'JSONL 追加前缀与已保存会话不符');
  }

  /** 缓存绑定实际写入的字节，不能在异步写入后重新读取调用者持有的事件。 */
  private remember(sessionId: string, info: Stats, prefix: { count: number; digest: string }): void {
    this.written.set(sessionId, { ...prefix, version: JsonlStorage.versionOf(info) });
  }

  private static versionOf(info: Stats): string {
    return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
  }

  /**
   * 列出目录内已有的会话 id（`.jsonl` 基名解码后，字典序）。
   * @returns 会话 id 列表。
   */
  public async listSessions(): Promise<readonly string[]> {
    try {
      const names = await readdir(this.directory);
      return names
        .filter((name) => name.endsWith('.jsonl'))
        .map((name) => SessionFileCodec.decode(name.slice(0, -'.jsonl'.length)))
        .filter(SessionFileCodec.visible)
        .sort();
    } catch {
      return [];
    }
  }

  /** 会话文件路径。
   * @param sessionId 会话标识。
   * @returns 该会话对应的 .jsonl 文件绝对/相对路径。
   */
  private fileOf(sessionId: string): string {
    return this.archives.mainFileOf(this.directory, sessionId);
  }

  /**
   * 解析 JSONL 文本为事件列表：逐行解析，**坏行即抛**（fail-closed）。
   *
   * 2026-11-08 审计 P3：部分编辑器会写 UTF-8 BOM。BOM 只应剥**开头一个**——旧实现
   * 把它留在首行，`JSON.parse` 失败导致**第一条事件恒被丢弃**（文件其余部分正常，
   * 更难察觉）。只剥一个而非全局替换，避免把正文里的 U+FEFF 当编码标记删掉。
   *
   * 2026-12-12 CR5 P1：自愈写入的 **tombstone 行跳过**（撕裂尾行标记不是业务事件）；
   * **中间**的坏行仍然抛 `STORAGE_CORRUPT`——能自愈的只有「文件尾被截断」，不是「历史缺了一段」。
   * @param content JSONL 全文（每行一个 JSON 对象）。
   * @returns 逐行解析出的事件数组（空行与 tombstone 跳过；任一业务行损坏即抛错）。
   */
  private parseLines(content: string): readonly SessionEvent[] {
    const events: SessionEvent[] = [];
    const body = content.startsWith('\uFEFF') ? content.slice(1) : content;
    for (const line of body.split('\n')) {
      if (line.trim() === '') {
        continue;
      }
      // 撕裂尾行自愈标记：如实跳过，不当业务事件解析（与 receiptChain/遥测链同口径）。
      if (DurableJsonlAppender.isTombstone(line)) {
        continue;
      }
      try {
        const event: unknown = JSON.parse(line);
        if (!SessionEventValidator.isEvent(event)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的会话事件');
        events.push(event);
      } catch (err) {
        // fail-closed：任一行损坏即拒绝整份历史（绝不把缺了一段的历史当完整历史续跑）。
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, 'JSONL 包含损坏事件', { cause: err });
      }
    }
    SessionEventValidator.assertSequence(events);
    return events;
  }
}
