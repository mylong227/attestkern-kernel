import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryFact } from '../../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { MemoryFactPatch } from '../../../contracts/ports/memory/longTermMemory/memoryFactPatch.ts';
import { ENV, KernelEnv } from '../../config/kernelEnv.ts';
import { Bm25Index } from '../../search/bm25Index.ts';
import { ArrayAt } from '../../util/arrayAt.ts';
import { AtomicFileWriter } from '../../util/concurrency/atomicFileWriter.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import { log } from '../../util/logger.ts';
import type { TextCodec } from './aesGcmTextCodec.ts';
import type { FileLongTermMemoryOptions } from "./fileLongTermMemory/fileLongTermMemoryOptions.ts";
import { MemoryGovernance } from './memoryGovernance.ts';
import { MemoryFactTrust } from './memoryFactTrust.ts';
import { SpacingEffect } from './spacingEffect.ts';
import {
TemporalFactGraph,
type TemporalConsolidateOptions,
type TemporalConsolidationReport,
type TemporalFactHit,
} from './temporalFactGraph.ts';
import { TimeDecay, type ScoredFact } from './timeDecay.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { FileLongTermMemoryOptions } from "./fileLongTermMemory/fileLongTermMemoryOptions.ts";

/**
 * @beta
 * 文件持久化长期记忆（#S28）：JSONL 落盘于 `<workspace>/.attestkern/longterm/memory.jsonl`，
 * 无第三方依赖、Node 20、Windows 可用。进程重启后自动重载；召回复用无第三方依赖 BM25 内核。
 *
 * 写入采用 append-only（每条事实一行），崩溃安全；损坏行启动时跳过不致命。
 * 索引按插入顺序维护，命中 `id` 即事实数组下标，与 BM25 文档下标对齐。
 *
 * 加密（#4.4 Vault 集成）：可注入 `codec`（默认恒等），每条事实行独立编码。
 * 因每条文本独立加密（随机 iv），append-only 不变量仍然成立，无需整文件重加密。
 *
 * 时间图（P2-1，**默认开启**）：内部维护 {@link TemporalFactGraph}，把可解析事实投影成
 * `subject-predicate-object` 事实卡；`recall` 同时取 BM25 命中与图命中并按 `factId` 合并
 * （`max(BM25, 图分)`，确定性；无图命中时分数与顺序与旧实现逐位一致），随后仍走原 `TimeDecay`。
 * 事实卡随 JSONL 持久化**重建**（构造时从 facts 重放，不额外落盘图）。抽取是**规则**而非语义解析，
 * 解析不出就不建边——边界见 `temporalFactGraph.ts` 的类注释。
 */
export class FileLongTermMemory implements LongTermMemoryPort {
  private readonly migratePlaintext: boolean;
  private readonly persistenceEnabled: boolean;
  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'file-longterm'）。 */
  public readonly name = 'file-longterm';

  /** 事实数组（插入序；数组下标即 BM25 文档 id）。 */
  private facts: MemoryFact[] = [];
  /** BM25 倒排索引（懒构建；脏时在下次召回前重建）。 */
  private bm25: Bm25Index | undefined;
  /** 脏标记：事实集变化（load/update/delete）后置真，触发索引重建。 */
  private dirty = false;
  /** 记忆时间图（默认启用；显式关闭时为 undefined，走纯 BM25 旧路径）。 */
  private readonly graph: TemporalFactGraph | undefined;
  /**
   * 间隔重复/遗忘曲线（R&D，**默认关**）：`ATTESTKERN_MEMORY_FORGETTING=1` 开启。
   * 开启后召回排序由「全局统一半衰期」升级为「每条独立稳定度 + 召回强化」
   * （机制与预注册边界见 `SpacingEffect` 类注释与 docs/NATURE_INSPIRED_RND_2026-10-27.md）；
   * 关闭时与旧行为逐位一致，且不写任何新字段。
   */
  private readonly spacing: boolean;
  /** 事实条数上限（0 = 不限）。 */
  private readonly maxFacts: number;
  /** 单次召回 token 预算（0 = 不限）。 */
  private readonly maxRecallTokens: number;
  /** 是否启用自动准入/provenance（`options.governance` 或 `ATTESTKERN_MEMORY_GOVERNANCE=1`）。 */
  private readonly governance: boolean;
  /** 适配器级强制作用域；所有读写/召回只触达该域（缺省不限制）。 */
  private readonly scopeId: string | undefined;

  /**
   * @param path JSONL 存储文件路径。
   * @param codec 每行文本编解码器（默认恒等；可注入 AES-GCM 加密编解码）。
   * @param halfLifeDays 时间衰减半衰期（天），召回重排用，默认 90。
   * @param clock 时钟函数（毫秒时间戳），测试可注入固定时钟，默认 Date.now。
   * @param untrustedPenalty 不可信来源事实的召回得分惩罚（0..1；默认 0.5，降低记忆投毒权重）。
   * @param temporalGraph 是否启用记忆时间图（P2-1，默认 true）；传 false 可完全回到纯 BM25 行为。
   * @param options 容量与召回预算（缺省 maxFacts=2000、maxRecallTokens=4000）。
   */
  public constructor(
    private readonly path: string,
    private readonly codec: TextCodec = { encode: (t) => t, decode: (t) => t },
    private readonly halfLifeDays: number = 90,
    private readonly clock: () => number = Date.now,
    private readonly untrustedPenalty: number = 0.5,
    temporalGraph: boolean = true,
    options: FileLongTermMemoryOptions = {},
  ) {
    this.persistenceEnabled = options.persist !== false;
    this.migratePlaintext = options.migratePlaintext === true;
    this.graph = temporalGraph ? new TemporalFactGraph() : undefined;
    this.spacing = KernelEnv.raw(ENV.memoryForgetting) === '1';
    this.maxFacts = Math.max(0, Math.floor(options.maxFacts ?? 2_000));
    this.maxRecallTokens = Math.max(0, Math.floor(options.maxRecallTokens ?? 4_000));
    this.governance =
      options.governance ??
      (KernelEnv.raw(ENV.memoryGovernance) === '0' ? false : true);
    const scope = options.scopeId?.trim();
    this.scopeId = scope === undefined || scope === '' ? undefined : scope;
    this.load();
  }

  /** 从 JSONL 重载既有事实（进程重启后跨会话记忆恢复）。
   * @returns 无返回值。
   */
  private load(): void {
    if (!this.persistenceEnabled) return;
    if (!existsSync(this.path)) {
      return;
    }
    const raw = readFileSync(this.path, 'utf8');
    let total = 0;
    let failures = 0;
    let sampleError: string | undefined;
    let migrated = false;
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') {
        continue;
      }
      total += 1;
      try {
        let decoded: string;
        try {
          decoded = this.codec.decode(trimmed);
        } catch (error) {
          if (!this.migratePlaintext || !trimmed.startsWith('{')) throw error;
          decoded = trimmed;
          migrated = true;
        }
        const parsed: unknown = JSON.parse(decoded);
        // 2026-11-12 审计 P1：载入必须过形状守卫——一条「合法 JSON 但缺 text」的行会
        // 在 recall 派生索引处炸 `undefined.toLowerCase()`，让该实例的 recall 永久不可用
        // （崩溃点远离损坏行，排查方向误导）。形状守卫 → 坏行计 failures，与解码失败同口径。
        if (!FileLongTermMemory.isFactShape(parsed)) {
          failures += 1;
          sampleError ??= 'fact shape invalid (id/text/importance required)';
          continue;
        }
        // 2026-12-12 CR5 P2（R5-p23-7）：旧存档里可能存在「provenance=tool 但 trust 缺省/trusted」的
        // 行——载入时按唯一真源归一，避免执行档（回灌过滤/标签/召回罚分）把工具来源事实当可信。
        this.facts.push(this.governance ? MemoryFactTrust.unify(parsed) : parsed);
      } catch (error) {
        // 损坏行跳过不阻断启动，但**必须留痕**（2026-11-07 审计 P1-3）：
        // 密钥源变化会让整库行同时解不开，旧实现静默吞掉 ⇒「重启后记忆无声蒸发」。
        failures += 1;
        sampleError ??= ErrorMessage.of(error);
      }
    }
    if (failures > 0) {
      log.warn('memory.load.decode_failed', {
        path: this.path,
        total,
        failures,
        allFailed: failures === total,
        sampleError,
      });
    }
    this.dirty = true;
    if (migrated) {
      if (failures > 0) throw new AttestError(ErrorCode.STORAGE_CORRUPT, '旧记忆存在损坏记录，拒绝覆盖原文件');
      this.persistAll(true);
    }
    // 图不单独落盘：进程重启后从 JSONL 读回的事实**重放**而来，保证派生索引与事实同源。
    this.graph?.rebuild(this.visibleFacts(this.scopeId), this.clock());
  }

  /** 写入一条持久事实（内存追加 + 落盘）。
   * @param fact 待写入的持久事实。
   * @returns 无返回值。
   */
  public remember(fact: MemoryFact): void {
    if (this.scopeId !== undefined && fact.scopeId !== undefined && fact.scopeId !== this.scopeId) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `MEMORY_SCOPE_MISMATCH: ${fact.scopeId} ≠ ${this.scopeId}`);
    }
    const scopeId = this.scopeId ?? fact.scopeId;
    const target: MemoryFact = scopeId !== undefined && fact.scopeId === undefined
      ? { ...fact, scopeId }
      : fact;
    const governed = this.governance ? this.governed(target) : target;
    if (this.governance) {
      const admission = MemoryGovernance.admit(governed, [...this.visibleFacts(scopeId)]);
      if (!admission.ok) {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, 
          `MEMORY_REJECTED: ${String(admission.reason ?? 'unknown')}`,
        );
      }
    }
    this.facts.push(governed);
    this.dirty = true;
    this.graph?.ingest(governed, this.clock());
    // 容量淘汰会**整文件重写**（文件里已是权威事实集：本条可能被留下，也可能刚被淘汰）。
    // 2026-11-08 审计 P0：旧实现重写后又无条件 append，于是被淘汰的事实重启后复活、
    // 未淘汰的本条在文件里出现两遍（同 id 双份）。重写已落盘 ⇒ 本条不得再 append。
    if (this.enforceCapacity() || !this.persistenceEnabled) {
      return;
    }
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      FileLongTermMemory.ensureTrailingNewline(this.path);
      appendFileSync(this.path, this.codec.encode(JSON.stringify(governed)) + '\n', 'utf8');
    } catch (error) {
      // 内存态保留（进程内仍可用），但**必须留痕**：旧实现静默吞掉，于是 remember() 照常返回、
      // 调用方以为事实已持久化，重启后却查无此条（2026-09-26 审计 S26）。
      this.reportPersistFailure('append', error);
    }
  }

  /**
   * 保证文件以换行结尾（追加前的修复步骤）。
   *
   * 为什么需要（2026-11-11 审计 P2）：上一次写入被崩溃/断电/ENOSPC 截断时，文件末尾会留一条
   * 没有换行的半截 JSON；`load()` 把该行当损坏跳过，但**不会修复文件**，于是下一次 `remember`
   * 的追加直接粘在这半截后面 ⇒ 新事实与垃圾拼成一行，重启后同样解码失败并被丢弃，
   * 而 `remember()` 正常返回（写入系统调用没报错）——「记忆无声蒸发」。
   *
   * 只补换行、**不截断**：半截行可能其实是完整 JSON（外部工具写的文件可能本就没有尾换行），
   * 截断会误删一条有效事实；补换行最坏只是把垃圾行隔离成单独一行（`load()` 已留痕）。
   *
   * @param path 事实文件路径（不存在或为空时不做事，由 append 自行创建）。
   * @returns 无返回值。
   */
  /** {@inheritdoc MemoryFact} 可靠性前提的最小形状：recall 派生索引（tokenize）只依赖这三者。 */
  private static isFactShape(value: unknown): value is MemoryFact {
    if (typeof value !== 'object' || value === null) return false;
    const fact = value as { readonly id?: unknown; readonly text?: unknown; readonly importance?: unknown };
    return (
      typeof fact.id === 'string' &&
      typeof fact.text === 'string' &&
      typeof fact.importance === 'number'
    );
  }

  private static ensureTrailingNewline(path: string): void {
    if (!existsSync(path)) return;
    const size = statSync(path).size;
    if (size === 0) return;
    const fd = openSync(path, 'r+');
    try {
      const tail = Buffer.alloc(1);
      const read = readSync(fd, tail, 0, 1, size - 1);
      if (read === 1 && tail[0] !== 0x0a) {
        // `r+` 的文件位置在 0，**必须显式给偏移**：否则换行写到文件开头（把首字节覆盖掉）。
        writeSync(fd, '\n', size);
      }
    } finally {
      closeSync(fd);
    }
  }

  /**
   * 为事实补来源证据（自动治理模式；已有 provenance 不覆盖），并把信任档统一到**一个字段**。
   *
   * 2026-12-12 CR5 P2（R5-p23-7）：治理层把来源写进 `provenance.sourceTrust`，而执行层
   * （`sessionInjector.trustedOnly`、primer 的未验证标签、`TimeDecay` 的 untrusted 罚分）
   * 只读 `fact.trust`。两处各自为政时，`remember` 工具写入的事实（`source:'tool'`、
   * `provenance.sourceTrust='tool'`）在回灌侧被当可信。现在信任档**只从 provenance 派生**
   * （旧事实回落 `trust`/`source`），再回写到 `trust`：tool 来源事实不得标可信。
   * @param fact 待写入事实。
   * @returns 带 provenance 且两档一致的事实。
   */
  private governed(fact: MemoryFact): MemoryFact {
    const unified = MemoryFactTrust.unify(fact);
    if (unified.provenance !== undefined) return unified;
    return {
      ...unified,
      provenance: MemoryGovernance.provenanceOf({
        text: unified.text,
        sourceEventIds: [],
        sourceTrust: MemoryFactTrust.sourceTrustOf(unified),
      }),
    };
  }

  /**

  /**
   * 单一真源的来源档：已有 provenance 时它的 `sourceTrust`；否则按旧口径从 `trust`/`source` 归一。
   * @param fact 事实。
   * @returns 来源档。
   */

  /**
   * 执行档与来源档对齐：tool 来源（含 `remember` 工具写入）与显式 untrusted 一律 untrusted，
   * 其余保持原标注（缺省 = 可信档）。
   * @param sourceTrust 来源档。
   * @param existing 事实原有 trust 标注。
   * @returns 执行档。
   */

  /**
   * 按自然语言召回 top-k 事实（BM25 + 时间图 + 时间衰减）。
   *
   * 候选合并：先取全部 BM25 命中；若启用时间图，再取图命中，按 `factId` 合并
   * （`max(BM25 分, 图分)`，确定性）。没有图命中的事实分数与旧实现**逐位相同**，
   * 因此既有排序不被扰动；随后统一走 `TimeDecay`（`expiresAt` 过滤 + 衰减 + untrusted 降权）。
   *
   * 边界：图命中只来自**有效**边（`validTo`/`expiresAt` 到点的边不参与图召回），但图
   * **不会**反过来删掉 BM25 命中——`validTo` 只影响图候选，事实自身的失效仍以 `expiresAt` 为准。
   *
   * @param query 自然语言查询
   * @param k 取回条数
   * @returns 重排后的事实序列（衰减得分降序）
   */
  public recall(query: string, k: number, scopeId?: string): readonly MemoryFact[] {
    const trimmed = query.trim();
    if (trimmed === '' || k <= 0 || this.facts.length === 0) {
      return [];
    }
    const effectiveScope = this.resolveScope(scopeId);
    if (effectiveScope === null) return [];
    if (this.dirty || this.bm25 === undefined) {
      this.rebuild();
    }
    const nowMs = this.clock();
    const scores = new Map<string, number>();
    const hits = (this.bm25 as Bm25Index).search(Bm25Index.tokenize(trimmed), this.facts.length);
    for (const hit of hits) {
      const fact = this.facts[hit.id];
      if (fact !== undefined) {
        scores.set(fact.id, hit.score);
      }
    }
    if (this.graph !== undefined) {
      for (const hit of this.graph.recall(trimmed, nowMs)) {
        const bm25Score = scores.get(hit.factId);
        if (bm25Score === undefined || hit.score > bm25Score) {
          scores.set(hit.factId, hit.score);
        }
      }
    }
    // 按事实插入序构造候选：与 BM25 旧路径同分同序（BM25 旧命中序对同分也是插入序），排序稳定。
    const items: ScoredFact[] = [];
    for (const fact of this.facts) {
      if (effectiveScope !== undefined && fact.scopeId !== effectiveScope) continue;
      if (fact.tombstonedAt !== undefined) continue;
      if (!FileLongTermMemory.isVisibleAt(fact, nowMs)) continue;
      const score = scores.get(fact.id);
      if (score !== undefined) {
        items.push({ fact, score });
      }
    }
    // 间隔重复（R&D，默认关）：开启时排序升级为「每条独立稳定度 + 召回强化」，
    // 并对命中条目做一次批量强化写回（60 秒防重）；关闭时与旧行为逐位一致。
    if (this.spacing) {
      const { ranked, reinforcements } = SpacingEffect.rankWithSpacing(
        items,
        nowMs,
        k,
        this.untrustedPenalty,
      );
      if (reinforcements.length > 0) {
        const at = new Date(nowMs).toISOString();
        this.updateMany(
          reinforcements.map((entry) => {
            const fact = this.facts.find((f) => f.id === entry.id);
            const stability = SpacingEffect.reinforcedStability(
              // 竞态边界：强化候选来自同一 facts 快照，正常路径必有 fact；
              // 并发删除使 id 落空时按 0 稳定度兜底（仅影响该条稳定度，不影响召回）。
              /* v8 ignore next 1 */
              fact === undefined ? 0 : SpacingEffect.stabilityOf(fact),
              entry.retention,
            );
            const priorCount = fact?.recallCount ?? 0;
            return {
              id: entry.id,
              patch: {
                lastRecallAt: at,
                recallCount: priorCount + 1,
                stabilityDays: stability,
              },
            };
          }),
        );
      }
      return this.boundByTokens(ranked);
    }
    return this.boundByTokens(
      TimeDecay.rankWithDecay(items, nowMs, this.halfLifeDays, k, this.untrustedPenalty),
    );
  }

  /**
   * 按条数上限淘汰（2026-10-29，A10）：先淘汰重要度低、再淘汰更旧的；保留项维持原插入序。
   * 淘汰后原子重写文件，避免 JSONL 无限增长。
   *
   * 返回值是「是否发生过淘汰并整文件重写」——调用方据此决定还要不要 append
   * （重写已把权威事实集落盘；再 append 会复活被淘汰的事实或重复写入本条）。
   * @returns 发生过淘汰（文件已重写）时为 true。
   */
  private enforceCapacity(): boolean {
    const scoped = this.visibleFacts(this.scopeId);
    if (this.maxFacts <= 0 || scoped.length <= this.maxFacts) return false;
    const overflow = scoped.length - this.maxFacts;
    const victims = [...scoped]
      .sort(
        (a, b) =>
          a.importance - b.importance ||
          Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
          (a.id < b.id ? -1 : 1),
      )
      .slice(0, overflow);
    const remove = new Set(victims);
    this.facts = this.facts.filter((fact) => !remove.has(fact));
    this.graph?.rebuild(this.facts, this.clock());
    log.warn('memory.capacity.evicted', { removed: remove.size, maxFacts: this.maxFacts });
    this.persistAll();
    return true;
  }

  /**
   * 按单次召回 token 预算截断（字符数/4 粗估；首条永不因预算被丢）。
   * @param facts 已排序的召回结果。
   * @returns 预算内的事实序列。
   */
  private boundByTokens(facts: readonly MemoryFact[]): MemoryFact[] {
    if (this.maxRecallTokens <= 0) return [...facts];
    const out: MemoryFact[] = [];
    let used = 0;
    for (const fact of facts) {
      const cost = Math.ceil(fact.text.length / 4);
      if (out.length > 0 && used + cost > this.maxRecallTokens) break;
      out.push(fact);
      used += cost;
    }
    return out;
  }

  /** 全部事实。
   * @returns 全部事实列表（插入序）。
   */
  public all(scopeId?: string): readonly MemoryFact[] {
    const effectiveScope = this.resolveScope(scopeId);
    return effectiveScope === null ? [] : [...this.visibleFacts(effectiveScope)];
  }

  /** 事实总数。 */
  public get count(): number {
    return this.scopeId === undefined ? this.facts.length : this.visibleFacts(this.scopeId).length;
  }

  /** 按 ID 取单条事实。
   * @param id 事实 id。
   * @returns 对应事实；不存在时为 undefined。
   */
  public get(id: string, scopeId?: string): MemoryFact | undefined {
    const effectiveScope = this.resolveScope(scopeId);
    if (effectiveScope === null) return undefined;
    return this.facts.find(
      (fact) => fact.id === id && (effectiveScope === undefined || fact.scopeId === effectiveScope),
    );
  }

  /** 编辑一条事实（内存 + 整文件原子重写）。
   * @param id 要编辑的事实 id。
   * @param patch 增量补丁（文本/主题/重要性可选；重要性夹紧到 1-5）。
   * @returns 是否编辑成功（id 不存在为 false）。
   */
  public update(id: string, patch: MemoryFactPatch): boolean {
    const idx = this.facts.findIndex(
      (fact) => fact.id === id && (this.scopeId === undefined || fact.scopeId === this.scopeId),
    );
    if (idx === -1) {
      return false;
    }
    const current = ArrayAt.at(this.facts, idx);
    const next: MemoryFact = {
      ...current,
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.topic !== undefined ? { topic: patch.topic } : {}),
      ...(patch.importance !== undefined
        ? { importance: Math.min(5, Math.max(1, Math.round(patch.importance))) }
        : {}),
      // 显式 `expiresAt: undefined` 表示清除失效时间 ⇒ 必须用 `in` 而不是 `!== undefined`。
      ...('expiresAt' in patch ? { expiresAt: patch.expiresAt } : {}),
      // 间隔重复记账字段（SpacingEffect 强化写回 / 管理 UI 手改）。
      ...(patch.lastRecallAt !== undefined ? { lastRecallAt: patch.lastRecallAt } : {}),
      ...(patch.recallCount !== undefined ? { recallCount: patch.recallCount } : {}),
      ...(patch.stabilityDays !== undefined ? { stabilityDays: patch.stabilityDays } : {}),
      ...('tombstonedAt' in patch ? { tombstonedAt: patch.tombstonedAt } : {}),
      ...('tombstoneReason' in patch ? { tombstoneReason: patch.tombstoneReason } : {}),
      ...(patch.text !== undefined && current.provenance !== undefined
        ? {
            provenance: {
              ...current.provenance,
              contentHash: MemoryGovernance.contentHash(patch.text),
            },
          }
        : {}),
    };
    this.facts[idx] = next;
    if (patch.text !== undefined || 'expiresAt' in patch) {
      // 文本/失效时间影响图：按事实自身时间重放该卡（幂等；不复活它曾取代的旧边，见类注释边界）。
      this.graph?.ingest(next, this.clock());
    }
    this.persistAll();
    return true;
  }

  /** 批量编辑（内存 + **一次**整文件原子重写）。
   *
   * 为什么需要它（2026-09-26 审计 S13）：退火器一步会更新上千条事实的重要性，若走 `update`
   * 就是上千次「整文件重写 + 重加密 + writeFileSync + renameSync」—— O(n²) 的同步 IO 把事件
   * 循环整段钉住。批量入口把落盘次数收敛为 1。
   * @param patches 待应用的补丁列表（未命中的 id 跳过）。
   * @returns 实际被修改的条数。
   */
  public updateMany(
    patches: readonly { readonly id: string; readonly patch: MemoryFactPatch }[],
  ): number {
    let changed = 0;
    const regraph: MemoryFact[] = [];
    for (const entry of patches) {
      const idx = this.facts.findIndex(
        (fact) => fact.id === entry.id && (this.scopeId === undefined || fact.scopeId === this.scopeId),
      );
      if (idx === -1) {
        continue;
      }
      const current = ArrayAt.at(this.facts, idx);
      const next: MemoryFact = {
        ...current,
        ...(entry.patch.text !== undefined ? { text: entry.patch.text } : {}),
        ...(entry.patch.topic !== undefined ? { topic: entry.patch.topic } : {}),
        ...(entry.patch.importance !== undefined
          ? { importance: Math.min(5, Math.max(1, Math.round(entry.patch.importance))) }
          : {}),
        ...('expiresAt' in entry.patch ? { expiresAt: entry.patch.expiresAt } : {}),
        // 间隔重复记账字段（SpacingEffect 强化写回）。
        ...(entry.patch.lastRecallAt !== undefined
          ? { lastRecallAt: entry.patch.lastRecallAt }
          : {}),
        ...(entry.patch.recallCount !== undefined ? { recallCount: entry.patch.recallCount } : {}),
        ...(entry.patch.stabilityDays !== undefined
          ? { stabilityDays: entry.patch.stabilityDays }
          : {}),
        ...('tombstonedAt' in entry.patch ? { tombstonedAt: entry.patch.tombstonedAt } : {}),
        ...('tombstoneReason' in entry.patch
          ? { tombstoneReason: entry.patch.tombstoneReason }
          : {}),
        ...(entry.patch.text !== undefined && current.provenance !== undefined
          ? {
              provenance: {
                ...current.provenance,
                contentHash: MemoryGovernance.contentHash(entry.patch.text),
              },
            }
          : {}),
      };
      this.facts[idx] = next;
      if (entry.patch.text !== undefined || 'expiresAt' in entry.patch) {
        regraph.push(next);
      }
      changed += 1;
    }
    if (changed > 0) {
      // 只有文本/失效时间影响图；纯重要性/主题补丁（退火器热路径）不重算图。
      for (const fact of regraph) {
        this.graph?.ingest(fact, this.clock());
      }
      this.persistAll();
    }
    return changed;
  }

  /** 删除一条事实（内存 + 整文件原子重写）。
   * @param id 要删除的事实 id。
   * @returns 是否删除成功（id 不存在为 false）。
   */
  public delete(id: string): boolean {
    const idx = this.facts.findIndex(
      (fact) => fact.id === id && (this.scopeId === undefined || fact.scopeId === this.scopeId),
    );
    if (idx === -1) {
      return false;
    }
    this.facts.splice(idx, 1);
    this.graph?.remove(id);
    this.persistAll();
    return true;
  }

  /**
   * 墓碑（保留事实供审计/管理，但 recall 不再召回）。
   * @param id 事实 id。
   * @param reason 墓碑原因（可选）。
   * @returns 成功为 true（id 不存在为 false）。
   */
  public tombstone(id: string, reason = ''): boolean {
    return this.update(id, MemoryGovernance.tombstonePatch(reason, new Date(this.clock())));
  }

  /**
   * 巩固记忆时间图（P2-1）：合并同 s+p+o 重复边、关闭过期边并返回统计。
   *
   * **不删除任何事实**（`facts`/JSONL 原样保留；图只是派生索引）；显式关闭图时返回全零统计。
   * 详细语义见 {@link TemporalFactGraph.consolidate}。
   * @param nowMs 当前时刻（毫秒；缺省取注入时钟）。
   * @param options 巩固选项（默认剪除已关闭边）。
   * @returns 巩固统计。
   */
  public consolidate(
    nowMs: number = this.clock(),
    options: TemporalConsolidateOptions = {},
  ): TemporalConsolidationReport {
    if (this.graph === undefined) {
      return { before: 0, after: 0, merged: 0, expired: 0, pruned: 0, active: 0 };
    }
    return this.graph.consolidate(nowMs, options);
  }

  /**
   * 时间图召回信号（内部能力，供外层记忆装饰器合并到自己的召回里）。
   *
   * 为什么不进 `LongTermMemoryPort`：图是 FileLongTermMemory 的实现细节，端口保持窄契约；
   * 生产默认的 `ResonantFieldEngine.recall` 会探测本可选方法并按 `factId` 取 `max` 合并。
   * @param query 自然语言查询。
   * @param nowMs 当前时刻（毫秒）。
   * @returns 图命中列表（图关闭时为空数组）。
   */
  public temporalRecall(query: string, nowMs: number): readonly TemporalFactHit[] {
    return this.graph?.recall(query.trim(), nowMs) ?? [];
  }

  /** @param query 查询。@param k 条数。@param point 有效时间与认知时间。@returns 历史事实。 */
  public recallAt(
    query: string,
    k: number,
    point: { readonly asOfMs: number; readonly knowledgeMs?: number },
    scopeId?: string,
  ): readonly MemoryFact[] {
    if (this.graph === undefined) throw new AttestError(ErrorCode.NOT_SUPPORTED, '时点召回需要时间图');
    const effectiveScope = this.resolveScope(scopeId);
    if (effectiveScope === null) return [];
    const ids = this.graph.recallAt(query, point.asOfMs, point.knowledgeMs).map((hit) => hit.factId);
    return ids.flatMap((id) => {
      const fact = this.facts.find(
        (entry) => entry.id === id && (effectiveScope === undefined || entry.scopeId === effectiveScope),
      );
      return fact === undefined || !FileLongTermMemory.isVisibleAt(fact, point.asOfMs, point.knowledgeMs) ||
        (fact.tombstonedAt !== undefined && Date.parse(fact.tombstonedAt) <= point.asOfMs) ? [] : [fact];
    }).slice(0, Math.max(0, k));
  }

  /** 作用域可见事实；未配置且未请求作用域时保留全量旧行为。 */
  private visibleFacts(scopeId: string | undefined): readonly MemoryFact[] {
    return scopeId === undefined ? this.facts : this.facts.filter((fact) => fact.scopeId === scopeId);
  }

  /** 解析请求作用域：适配器钉住 scope 时，跨域请求返回 null（fail-closed）。 */
  private resolveScope(requested: string | undefined): string | undefined | null {
    if (this.scopeId === undefined) return requested;
    if (requested !== undefined && requested !== this.scopeId) return null;
    return this.scopeId;
  }

  /** 时间不可解析时比较为 false；缺省时间沿用 createdAt，认知时间缺省沿用有效时点。 */
  private static isVisibleAt(fact: MemoryFact, asOfMs: number, knowledgeMs: number = asOfMs): boolean {
    return Date.parse(fact.validAt ?? fact.createdAt) <= asOfMs && Date.parse(fact.recordedAt ?? fact.createdAt) <= knowledgeMs;
  }

  /**
   * 记忆时间图句柄（诊断 / 管理 UI / 判据用）。
   * @returns 时间图实例；构造时显式关闭则为 undefined。
   */
  public get factGraph(): TemporalFactGraph | undefined {
    return this.graph;
  }

  /** 用全量事实原子重写文件（2026-11-08 审计 P1：收敛到共享 `AtomicFileWriter.writeSync`）。
   *
   * 旧实现用固定 `<path>.tmp` 名：两个进程同时重写会互相截断同一个临时文件，
   * 且没有 Windows EPERM 重试与 fsync。共享实现使用唯一临时名 + 有界重试，失败仍留痕。
   * @returns 无返回值。
   */
  private persistAll(throwOnFailure = false): void {
    if (!this.persistenceEnabled) return;
    this.dirty = true;
    try {
      const lines =
        this.facts.map((fact) => this.codec.encode(JSON.stringify(fact))).join('\n') + '\n';
      AtomicFileWriter.writeSync(this.path, lines, { mode: 0o600, durable: throwOnFailure });
    } catch (error) {
      // 同上：内存态照常反映最新，但落盘失败必须可观测（否则「改了但没存」无人知晓）。
      this.reportPersistFailure('rewrite', error);
      // 集成边界：磁盘写失败在正常测试环境不可稳定构造（需 ENOSPC/权限/只读挂载）；
      // `throwOnFailure` 为上抛开关，语义是「调用方要求 durable 时把失败交还」。
      /* v8 ignore next 2 */
      if (throwOnFailure) throw error;
    }
  }

  /**
   * 上报一次持久化失败（结构化 warn，带路径与失败模式）。
   *
   * 刻意**不抛出**：长期记忆是 best-effort 增强，落盘失败不该中断主流程（改记忆的回合仍应完成）。
   * 但静默吞掉会让「调用方以为已持久化」成为事实——留痕是这个取舍成立的前提。
   * @param stage 失败阶段（`append` 单条追加 / `rewrite` 全量重写）。
   * @param error 原始错误。
   * @returns 无返回值。
   */
  private reportPersistFailure(stage: 'append' | 'rewrite', error: unknown): void {
    log.warn('memory.longterm.persist_failed', {
      stage,
      path: this.path,
      error: ErrorMessage.of(error),
    });
  }

  /** 用全量事实重建 BM25 索引。
   * @returns 无返回值。
   */
  private rebuild(): void {
    const next = new Bm25Index();
    next.addDocuments(this.facts.map((fact) => Bm25Index.tokenize(fact.text)));
    this.bm25 = next;
    this.dirty = false;
  }
}
