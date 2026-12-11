import type { MemoryFact } from '../../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import { TemporalCardLifecycle } from './temporalCardLifecycle.ts';
import type { TemporalFactCard } from './temporalFactCard.ts';
import type { TemporalFactHit } from "./temporalFactGraph/temporalFactHit.ts";
import { TemporalGraphScorer } from './temporalGraphScorer.ts';
import { TemporalTripleParser } from './temporalTripleParser.ts';

export type { TemporalFactCard } from './temporalFactCard.ts';
export type { TemporalConsolidateOptions } from "./temporalFactGraph/temporalConsolidateOptions.ts";
export type { TemporalConsolidationReport } from "./temporalFactGraph/temporalConsolidationReport.ts";
export type { TemporalFactHit } from "./temporalFactGraph/temporalFactHit.ts";

import type { TemporalConsolidateOptions } from "./temporalFactGraph/temporalConsolidateOptions.ts";

import type { TemporalConsolidationReport } from "./temporalFactGraph/temporalConsolidationReport.ts";

/**
 * @beta
 * 记忆时间图（P2-1）：把长期记忆事实投影成「事实卡」有向图，提供**时间有效性召回**与**巩固**。
 *
 * ## 抽取
 *
 * 三元组抽取与实体/谓词归一化是确定性规则（无模型、无第三方依赖），细节见
 * {@link TemporalTripleParser}；抽不出即不建边，不用语义猜测补齐。
 *
 * ## 时间有效性（有效区间）
 *
 * - `validFrom` 取事实 `validAt`，缺省回落 `createdAt`（解析失败时用 ingest 时刻），这样
 *   「进程重启后从 facts 重建」与「增量 ingest」得到同一张图（可复现，`CODE_STANDARD` §12.1-5）。
 * - 同一 `subject + predicate` 的**新**事实把**旧**边（`validFrom` 不晚于新事实者）的
 *   `validTo` 置为新事实的 `validFrom`；`validTo <= now` 的边不再参与召回。
 * - `expiresAt` 到点的事实同样不再参与召回（与 `TimeDecay.isExpired` 的 `<=` 口径一致）。
 * - 召回按 `validFrom` 与 `recordedAt` 重建查询时点已生效、已知的版本；未来事实不会提前暴露。
 *
 * ## 已知边界（如实登记，别当成语义图）
 *
 * - 只认英文/符号模式；中文关系句（「项目使用 pnpm」「用户偏好暗色主题」）抽不出，
 *   于是中文事实通常没有事实卡——这是有意的失败方向：宁可没有图命中走原 BM25，也不乱连边。
 * - 同一 subject+predicate 视为**单值**：`user prefers dark` 与 `user prefers vim` 会互相取代
 *   （多值谓词需要模型判定，规则层不臆断）。
 * - `update` 改写事实文本后按该事实的 `createdAt` 重新定位时间（而非编辑墙钟），以保持重建可复现。
 * - `delete` 摘除该事实的历史卡；剩余事实重新裁决版本，与仅用剩余事实重建的结果一致。
 */
export class TemporalFactGraph {
  /** 事实 id → 事实卡（Map 插入序即 ingest 序，巩固的同刻裁决依赖它保持确定性）。 */
  private readonly byFact = new Map<string, TemporalFactCard>();
  /** 全量历史索引；当前视图剪枝不删除历史时点查询需要的事实。 */
  private readonly historyByFact = new Map<string, TemporalFactCard>();
  /** 三元组解析器（确定性规则抽取，无模型）。 */
  private readonly parser = new TemporalTripleParser();
  /** 事实卡生命周期策略（有效性与重复组保留裁决）。 */
  private readonly lifecycle = new TemporalCardLifecycle();
  /** 图召回打分器（token 重合计分与同分排序）。 */
  private readonly scorer = new TemporalGraphScorer();

  /**
   * 写入/更新一条事实的卡（幂等：同一 `factId` 先摘旧卡再重算）。
   *
   * 抽不出三元组时不建边（若该事实此前有卡，旧卡仍会被摘除——文本已不可解析，旧边不再成立）。
   * @param fact 记忆事实（`text` 用于抽三元组，`createdAt`/`expiresAt` 用于定时间）。
   * @param nowMs 当前时刻（毫秒）：仅当 `createdAt` 无法解析时作为 `validFrom` 的回退。
   * @returns 无返回值。
   */
  public ingest(fact: MemoryFact, nowMs: number = Date.now()): void {
    this.byFact.delete(fact.id);
    this.historyByFact.delete(fact.id);
    const triple = this.parser.extract(fact.text);
    if (triple === undefined) {
      return;
    }
    const validFrom = TemporalFactGraph.epochOf(fact.validAt) ?? TemporalFactGraph.epochOf(fact.createdAt) ?? nowMs;
    const recordedAt = TemporalFactGraph.epochOf(fact.recordedAt) ?? TemporalFactGraph.epochOf(fact.createdAt) ?? nowMs;
    const card: TemporalFactCard = {
      factId: fact.id,
      subject: triple.subject,
      predicate: triple.predicate,
      object: triple.object,
      text: fact.text,
      validFrom,
      validTo: undefined,
      recordedAt,
      trust: fact.trust === 'untrusted' ? 'untrusted' : 'trusted',
      expiresAt: TemporalFactGraph.epochOf(fact.expiresAt),
    };
    this.closeSuperseded(card);
    this.byFact.set(fact.id, card);
    this.historyByFact.set(fact.id, card);
  }

  /**
   * 从全量事实重建图（进程重启 / 外部重载后的唯一恢复入口）。
   *
   * 按事实数组顺序逐条 ingest；因 `validFrom` 由每条事实的 `createdAt` 决定，
   * 重建结果与「同样的写入顺序做增量 ingest」一致（不依赖墙钟）。
   * @param facts 全量事实（顺序即持久化顺序）。
   * @param nowMs 当前时刻（毫秒）：仅作非法 `createdAt` 的回退。
   * @returns 无返回值。
   */
  public rebuild(facts: readonly MemoryFact[], nowMs: number = Date.now()): void {
    this.byFact.clear();
    this.historyByFact.clear();
    for (const fact of facts) {
      this.ingest(fact, nowMs);
    }
  }

  /**
   * 摘除一条事实的卡。
   * @param factId 事实 id。
   * @returns 确实摘除了卡返回 true；该事实本来没有卡返回 false。
   */
  public remove(factId: string): boolean {
    const historical = this.historyByFact.delete(factId);
    return this.byFact.delete(factId) || historical;
  }

  /**
   * 按查询 token 与 s/p/o 的重合度召回当前已知且生效的边。
   *
   * 打分（确定性，0..1）：`0.4 × 主语重合 + 0.3 × 谓词重合 + 0.3 × 宾语重合`，
   * 其中「重合」用 Dice 系数 `2|Q∩E| / (|Q|+|E|)`（`Q` 为查询 token 集，`E` 为该槽位 token 集）。
   * 当前查询与历史查询共用双时态裁决；未来生效或尚未记录的事实不提前进入模型上下文。
   * @param query 自然语言查询（空串或纯标点返回空数组）。
   * @param nowMs 当前时刻（毫秒）。
   * @returns 命中列表：图得分降序；同分按 `factId` 字典序（确定性）。
   */
  public recall(query: string, nowMs: number): readonly TemporalFactHit[] {
    return this.recallAt(query, nowMs, nowMs);
  }

  /**
   * 时点召回：按有效时间与认知时间构建当时的事实版本；当前查询也使用同一裁决。
   *
   * 与 `recall(now)` 的分工：`asOfMs` 早于生效时刻的查询（回填历史 / 审计重建）会被
   * `validFrom > asOf` 过滤（当时尚不为真）；`recordedAt > knowledgeMs` 的卡不入选——
   * 「内核当时还不知道」的事实不得穿越进时点答案。
   * @param query 自然语言查询。
   * @param asOfMs 时点（毫秒）：按此时刻判有效性。
   * @param knowledgeMs 认知时刻（毫秒）：只召回内核在该时刻**已记录**的卡。
   * @returns 命中列表（排序同 `recall`）。
   */
  public recallAt(query: string, asOfMs: number, knowledgeMs: number = asOfMs): readonly TemporalFactHit[] {
    return this.hitsOf(this.cardsAt(asOfMs, knowledgeMs), query, asOfMs);
  }

  private cardsAt(asOfMs: number, knowledgeMs: number): readonly TemporalFactCard[] {
    const known = [...this.historyByFact.values()]
      .filter((card) => card.recordedAt <= knowledgeMs)
      .sort((left, right) => left.validFrom - right.validFrom || left.recordedAt - right.recordedAt);
    const versions = new Map<string, TemporalFactCard>();
    for (const card of known) {
      const key = `${card.subject}\0${card.predicate}`;
      const previous = versions.get(key);
      if (card.validFrom > asOfMs) {
        if (previous !== undefined && previous.validTo === undefined) versions.set(key, { ...previous, validTo: card.validFrom });
        continue;
      }
      versions.set(key, { ...card, validTo: undefined });
    }
    return [...versions.values()];
  }

  private hitsOf(cards: Iterable<TemporalFactCard>, query: string, atMs: number): readonly TemporalFactHit[] {
    const queryTokens = new Set(this.scorer.tokensOf(query));
    if (queryTokens.size === 0) {
      return [];
    }
    const hits: TemporalFactHit[] = [];
    for (const card of cards) {
      if (!this.lifecycle.isActive(card, atMs)) {
        continue;
      }
      const score = this.scorer.score(queryTokens, card);
      if (score <= 0) {
        continue;
      }
      hits.push({ factId: card.factId, score, card });
    }
    hits.sort(
      (left, right) =>
        right.score - left.score || this.scorer.compareIds(left.factId, right.factId),
    );
    return hits;
  }

  /**
   * 巩固（P2-1）：合并同 `s+p+o` 的重复边、关闭过期边，并给出统计。
   *
   * **只动图，不动事实**：本方法不删除任何 `MemoryFact`（`FileLongTermMemory` 层同样不删）。
   * 步骤：
   * 1. `expiresAt <= now` 的边关闭（计 `expired`）；
   * 2. 同 `s+p+o` 的重复边只留最新（`validFrom` 最大；同刻取后 ingest 者），
   *    其余关闭并计 `merged`（已因 ingest 取代而关闭的历史重复边也计入，统计口径是「同三元组冗余边」）；
   * 3. 默认剪除所有已关闭/过期边（计 `pruned`；`keepClosed: true` 时保留，仍不参与召回）。
   *
   * 剪除只影响当前视图；historyByFact 保留原始时间信息，recallAt 不受剪枝影响。
   * @param nowMs 当前时刻（毫秒）。
   * @param options 巩固选项（默认剪除关闭边）。
   * @returns 巩固统计（before/after/merged/expired/pruned/active）。
   */
  public consolidate(
    nowMs: number,
    options: TemporalConsolidateOptions = {},
  ): TemporalConsolidationReport {
    const before = this.byFact.size;
    let expired = 0;
    for (const card of [...this.byFact.values()]) {
      if (card.expiresAt === undefined || card.expiresAt > nowMs) {
        continue;
      }
      if (this.closeIfOpen(card, nowMs)) {
        expired += 1;
      }
    }
    let merged = 0;
    for (const group of this.lifecycle.duplicateGroups(this.byFact)) {
      const newest = this.lifecycle.newestOf(group, nowMs);
      merged += group.length - 1;
      for (const card of group) {
        if (card !== newest) {
          this.closeIfOpen(card, nowMs);
        }
      }
    }
    let pruned = 0;
    if (options.keepClosed !== true) {
      for (const [factId, card] of [...this.byFact]) {
        if (card.validTo !== undefined && card.validTo <= nowMs) {
          this.byFact.delete(factId);
          pruned += 1;
        }
      }
    }
    const active = this.activeSize(nowMs);
    return { before, after: this.byFact.size, merged, expired, pruned, active };
  }

  /**
   * 当前索引中的边数（含已关闭边；剪除后只剩活跃边）。
   * @returns 边数。
   */
  public size(): number {
    return this.byFact.size;
  }

  /**
   * 当前时刻仍可召回的活跃边数。
   * @param nowMs 当前时刻（毫秒）。
   * @returns 活跃边数。
   */
  public activeSize(nowMs: number): number {
    let active = 0;
    for (const card of this.cardsAt(nowMs, nowMs)) {
      if (this.lifecycle.isActive(card, nowMs)) {
        active += 1;
      }
    }
    return active;
  }

  /**
   * 全部事实卡快照（调试 / 管理 UI 用）。
   * @returns 事实卡数组（ingest 序）。
   */
  public cards(): readonly TemporalFactCard[] {
    return [...this.byFact.values()];
  }

  /**
   * 按事实 id 取卡。
   * @param factId 事实 id。
   * @returns 对应事实卡；不存在时为 undefined。
   */
  public cardOf(factId: string): TemporalFactCard | undefined {
    return this.byFact.get(factId);
  }

  /**
   * 关闭被新卡取代的旧边：同主语 + 同谓词、且 `validFrom` 不晚于新卡者。
   * @param next 新写入的卡。
   * @returns 无返回值。
   */
  private closeSuperseded(next: TemporalFactCard): void {
    for (const other of [...this.byFact.values()]) {
      if (other.subject !== next.subject || other.predicate !== next.predicate) {
        continue;
      }
      if (other.validTo !== undefined || other.validFrom > next.validFrom) {
        continue;
      }
      this.byFact.set(other.factId, { ...other, validTo: next.validFrom });
    }
  }

  /**
   * 若卡仍处于打开状态，则在 `atMs` 关闭它（已关闭的卡不覆盖原 `validTo`）。
   * @param card 待关闭的卡。
   * @param atMs 关闭时刻（毫秒；不早于该卡的 `validFrom`）。
   * @returns 本次确实执行了关闭返回 true；卡本就已关闭返回 false。
   */
  private closeIfOpen(card: TemporalFactCard, atMs: number): boolean {
    if (card.validTo !== undefined) {
      return false;
    }
    this.byFact.set(card.factId, {
      ...card,
      validTo: Math.max(card.validFrom, atMs),
    });
    return true;
  }

  /**
   * 解析 ISO 时间为毫秒时间戳（缺省或解析失败返回 undefined）。
   * @param iso ISO 时间串（可缺省）。
   * @returns 有限毫秒时间戳；不可用时为 undefined。
   */
  private static epochOf(iso: string | undefined): number | undefined {
    if (iso === undefined) {
      return undefined;
    }
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
}
