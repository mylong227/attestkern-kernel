import { randomUUID } from 'node:crypto';
import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryFact } from '../../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { MemoryExtractorPort } from '../../../contracts/ports/memory/memoryExtractor/memoryExtractorPort.ts';
import type { ModelPort, ModelRequest } from '../../../contracts/ports/model/model.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { HarnessTexts } from '../../core/api/messages.ts';
import { log } from '../../util/api/logging.ts';
import { ReasoningBudget } from '../../core/api/tokens.ts';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { StepCancellation } from '../../../foundation/stepCancellation.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import { MemoryGovernance } from './memoryGovernance.ts';
import type { MemoryExtractorOptions } from "./memoryExtractor/memoryExtractorOptions.ts";
export type { MemoryExtractorOptions } from "./memoryExtractor/memoryExtractorOptions.ts";

/**
 * @beta
 * 长期记忆蒸馏器（#S28，两阶段 LLM 蒸馏）：
 * 把回合事件（用户/助手/工具输出）蒸馏为可跨会话复用的持久事实，沉淀进长期记忆。
 *
 * - 阶段一（LLM 抽取）：用模型从回合文本抽取 salient 事实（用户偏好/约定/决策/坑）。
 * - 阶段二（确定性合并）：与既有事实做归一化去重，避免重复沉淀；不调用模型，低成本。
 *
 * 由 `TurnRunner` 在回合末注入式调用（config 统一装配，不 new 在循环内），
 * 通过内部游标避免每回合重复蒸馏同一段历史。
 */
export class MemoryExtractor implements MemoryExtractorPort {
  public static readonly DEFAULT_MAX_FACTS_PER_TURN = 8;
  private readonly reasoningEffort = ReasoningBudget.auxiliary('memory', undefined, adapterEnvironment.current());

  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'memory-extractor'）。 */
  public readonly name = 'memory-extractor';

  /** 游标跟踪的会话数上限（超出淘汰最早活跃者；512 个游标仅几 KB）。 */
  private static readonly MAX_TRACKED_SESSIONS = 512;

  /** 已加载的会话游标缓存；持久进度由 cursorStore 保存。 */
  private readonly cursors = new Map<string, number>();

  /**
   * @param model 用于阶段一抽取的模型端口。
   * @param store 沉淀目标：长期记忆端口（去重与写入均经它）。
   * @param opts 蒸馏选项（每回合上限与文本截断，全有默认）。
   */
  public constructor(
    private readonly model: ModelPort,
    private readonly store: LongTermMemoryPort,
    private readonly opts: MemoryExtractorOptions = {},
  ) {
    if (opts.scopeId !== undefined) this.opts = { ...opts, scopeId: MemoryGovernance.scope(opts.scopeId) };
  }

  /** 固化门禁与存储装配共用的实际写入目标。 */
  public get writeTargets(): readonly string[] | undefined { return this.opts.writeTargets; }

  /**
   * 当前时刻（毫秒）：`opts.now` 优先，缺省墙钟。
   * @returns 毫秒时间戳。
   */
  private nowMs(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** 抽取未消费事件；事实与持久游标写入成功后才推进进度，取消保留旧游标。 */
  public async consolidate(events: readonly SessionEvent[], sessionId: string, options?: { readonly maxEvents?: number; readonly signal?: AbortSignal | undefined }): Promise<number> {
    if (options?.signal?.aborted === true) return 0;
    const { scopeId, writeTargets } = this.opts;
    const cursorKey = scopeId === undefined && !writeTargets?.length
      ? `memoryConsolidationCursor:${sessionId}`
      : `memoryConsolidationCursorV2:${JSON.stringify([writeTargets?.[0], scopeId, sessionId])}`;
    if (!this.cursors.has(sessionId)) {
      const raw = await this.opts.cursorStore?.get(cursorKey);
      const saved: unknown = raw === undefined ? 0 : JSON.parse(raw);
      if (!Shape.isNonNegativeInt(saved)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '记忆固化游标损坏');
      this.setCursor(sessionId, saved);
    }
    StepCancellation.throwIfCancelled(options?.signal);
    const start = this.cursors.get(sessionId) ?? 0;
    const fresh = this.takeFresh(events, sessionId).slice(0, options?.maxEvents);
    if (fresh.length === 0) {
      return 0;
    }
    const includeToolOutput = this.opts.includeToolOutput === true;
    const includeAssistantOutput = this.opts.includeAssistantOutput === true;
    const transcript = MemoryExtractor.transcriptOf(
      fresh,
      this.opts.maxTranscriptChars ?? 6000,
      includeToolOutput,
      includeAssistantOutput,
    );
    let added = 0;
    if (transcript.length > 0) {
      const extracted = await this.extract(transcript, options?.signal);
      const max = this.opts.maxFactsPerTurn ?? MemoryExtractor.DEFAULT_MAX_FACTS_PER_TURN;
      // 已有事实的**字符集**指纹（近似判定的输入；每次 consolidate 重建，含本轮刚写入的）。
      // 只与**未过期**事实比对：已失效的旧事实不应再参与 duplicate/supersede 判定。
      const known = MemoryGovernance.scoped(this.store.all(scopeId), scopeId)
        .filter((fact) => fact.tombstonedAt === undefined && (fact.expiresAt === undefined || Date.parse(fact.expiresAt) > this.nowMs()))
        .map((fact) => ({ id: fact.id, ...MemoryExtractor.fingerprintOf(fact.text) }));
      for (const text of extracted) {
        StepCancellation.throwIfCancelled(options?.signal);
        if (added >= max) {
          break;
        }
        const norm = MemoryExtractor.normalize(text);
        if (norm === '') {
          continue;
        }
        const next = MemoryExtractor.fingerprintOf(text);
        // G9/M2（2026-10-03）：写入质量三态——**近似重复**（不新增）/ **冲突替代**（旧事实失效）/
        // **新事实**（入库）。判定全靠本类内的确定性启发式（无模型、可离线判死），细节见
        // `classifyAgainst` 的 JSDoc 与阈值常量。
        let superseded: string | undefined;
        let duplicated = false;
        for (const prev of known) {
          const verdict = MemoryExtractor.classifyAgainst(next, prev);
          if (verdict === 'duplicate') {
            duplicated = true;
            break;
          }
          if (verdict === 'supersede') {
            superseded = prev.id;
            break;
          }
        }
        if (duplicated) {
          continue;
        }
        const fact: MemoryFact = {
          id: randomUUID(),
          text,
          importance: 3,
          createdAt: new Date(this.nowMs()).toISOString(),
          sessionId,
          source: 'consolidated',
          ...(this.opts.scopeId !== undefined ? { scopeId: this.opts.scopeId } : {}),
          // 只有"显式把工具输出喂进抽取器"的回合才可能被工具输出里的文本左右 ⇒ 标为未验证。
          // 默认档（排除工具输出）下不设该字段：事实只源自 user/assistant 文本。
          ...(includeToolOutput || includeAssistantOutput ? { trust: 'untrusted' as const } : {}),
        };
        // 治理拒绝是永久结果。暂时未保存则保留原游标，下次重试时已成功的条目会被去重。
        try {
          const result = MemoryGovernance.commit(this.store, fact, superseded === undefined ? [] : [superseded]);
          if (result !== 'stored') return added;
        } catch (error) {
          log.warn('memoryExtractor.consolidate.remember_failed', {
            sessionId,
            factId: fact.id,
            error: ErrorMessage.of(error),
          });
          if (!ErrorMessage.of(error).includes('MEMORY_REJECTED')) return added;
          continue;
        }
        known.push({ id: fact.id, ...next });
        if (superseded !== undefined) {
          // 旧事实已置 expiresAt：移出本轮比对集，避免下一轮对同一文本再次判定 supersede 而重复入库。
          const stale = known.findIndex((entry) => entry.id === superseded);
          if (stale >= 0) known.splice(stale, 1);
          log.info(`记忆冲突替代：旧事实 ${String(superseded)} 失效（新事实 ${String(fact.id)} 取而代之）`, {
            event: 'memory_superseded',
            oldId: superseded,
            newId: fact.id,
          });
        }
        added += 1;
      }
    }
    StepCancellation.throwIfCancelled(options?.signal);
    const nextCursor = (start > events.length ? 0 : start) + fresh.length;
    await this.opts.cursorStore?.set(cursorKey, JSON.stringify(nextCursor));
    this.setCursor(sessionId, nextCursor);
    return added;
  }

  /** 取游标后的增量；历史压缩变短时从头重放，事实去重保持幂等。 */
  private takeFresh(events: readonly SessionEvent[], sessionId: string): readonly SessionEvent[] {
    // 2026-11-11 审计 P1：游标超过长度（压缩/回卷后）必须**按 0 重放**——此前
    // `Math.min(cursor, length)` 夹取会把压缩投影出的新前缀当成「已蒸馏」静默跳过，
    // 且每次压缩都重复跳过。重放安全由阶段二去重保证（宁可漏报也不重复的反面）。
    const raw = this.cursors.get(sessionId) ?? 0;
    const cursor = raw > events.length ? 0 : raw;
    const fresh = events.slice(cursor);
    if (fresh.length === 0) {
      this.setCursor(sessionId, events.length);
    }
    return fresh;
  }

  /** 更新会话游标缓存并淘汰最久未使用的会话。 */
  private setCursor(sessionId: string, cursor: number): void {
    // 先删再设：让 Map 的插入序反映「最近活跃」，淘汰时删的才是真正最旧的。
    this.cursors.delete(sessionId);
    this.cursors.set(sessionId, cursor);
    if (this.cursors.size > MemoryExtractor.MAX_TRACKED_SESSIONS) {
      const oldest = this.cursors.keys().next().value;
      if (oldest !== undefined) {
        this.cursors.delete(oldest);
      }
    }
  }

  /** 将增量文本送入模型；传递信号并与取消竞速，迟到结果不会继续写入。 */
  private async extract(transcript: string, signal?: AbortSignal): Promise<string[]> {
    const prompt = HarnessTexts.memory('extractPrompt', { transcript });
    const request: ModelRequest = {
      messages: [{ role: 'user', content: prompt }],
      tools: [],
      role: 'memory',
      reasoningEffort: this.reasoningEffort,
      maxOutputTokens: 1_500,
      ...(signal === undefined ? {} : { signal }),
    };
    const output = await StepCancellation.wait(this.model.generate(request), signal);
    return MemoryExtractor.parseFacts(output.text ?? '');
  }

  /**
   * 从事件抽取可蒸馏文本（user/assistant/system；`tool_result` 见下），拼接为回合片段。
   *
   * ## 投毒闸（G9/M3，2026-10-03 第十四轮）
   *
   * `tool_result` 是**不可信内容**的天然载体（网页/第三方命令输出/被读文件都可能带指使性文本），
   * 而抽取提示恰恰要求记住"环境事实、踩过的坑"——那是指令文本的最佳伪装位。故**默认不并入**；
   * 并且即使不并入，也在片段里**显式标注"已按信任策略省略"**，避免抽取器凭空脑补被省略的内容。
   *
   * @param events 会话事件序列。
   * @param limit 文本字符上限（超出截断）。
   * @param includeToolOutput 是否并入 `tool_result` 输出（默认 false；显式 opt-in 才为 true）。
   * @returns 拼接后的回合文本（已截断）。
   */
  private static transcriptOf(
    events: readonly SessionEvent[],
    limit: number,
    includeToolOutput = false,
    includeAssistantOutput = false,
  ): string {
    const lines: string[] = [];
    let omittedToolResults = 0;
    for (const event of events) {
      const payload = event.payload as Record<string, unknown> | undefined;
      if (payload === undefined) {
        continue;
      }
      let text: string | undefined;
      switch (event.type) {
        case 'user':
          text = typeof payload['content'] === 'string' ? (payload['content'] as string) : undefined;
          break;
        case 'assistant':
        case 'system':
          if (!includeAssistantOutput) break;
          text =
            typeof payload['content'] === 'string' ? (payload['content'] as string) : undefined;
          break;
        case 'tool_result':
          if (!includeToolOutput) {
            omittedToolResults += 1;
            break;
          }
          text = typeof payload['output'] === 'string' ? (payload['output'] as string) : undefined;
          break;
        default:
          break;
      }
      if (text !== undefined && text.trim() !== '') {
        lines.push(text);
      }
    }
    // 省略说明只在**确有可蒸馏内容**时附上：若本回合只有工具输出（没有任何 user/assistant 文本），
    // 那就**根本不该抽调取器**——"没有可信内容可蒸馏"不等于"有一段说明文字可以蒸馏"
    //（2026-10-03 实测：首版无条件附说明 ⇒ 只含工具输出的回合也产出了事实）。
    if (omittedToolResults > 0 && lines.length > 0) {
      lines.push(HarnessTexts.memory('toolOutputOmitted', { count: String(omittedToolResults) }));
    }
    const joined = lines.join('\n');
    return joined.length <= limit ? joined : joined.slice(0, limit);
  }

  /**
   * 解析模型返回的 JSON 事实数组，鲁棒处理前缀/后缀废话。
   * @param text 模型原始输出
   * @returns 抽取出的事实字符串数组（解析失败为空数组）
   */
  private static parseFacts(text: string): string[] {
    const trimmed = text.trim();
    if (trimmed === '') {
      return [];
    }
    const start = trimmed.indexOf('[');
    const end = trimmed.lastIndexOf(']');
    if (start === -1 || end === -1 || end <= start) {
      return [];
    }
    try {
      const arr = JSON.parse(trimmed.slice(start, end + 1));
      // slice 必以 `[` 开头、`]` 结尾，JSON.parse 成功即数组；`!Array.isArray` 分支不可达。
      /* v8 ignore next 3 */
      if (!Array.isArray(arr)) {
        return [];
      }
      return arr
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .map((item) => item.trim());
    } catch {
      return [];
    }
  }

  /**
   * 归一化事实文本用于去重（小写、去标点、折叠空白）。
   * @param text 原始事实文本
   * @returns 归一化后的文本（用于去重比较）
   */
  private static normalize(text: string): string {
    return text
      .toLowerCase()
      .replace(/[\p{P}\p{S}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * 事实指纹（G9/M2，2026-10-03）：拆成**骨架**（非 ASCII 字符集）与**值位**（ASCII 词元）。
   *
   * ## 为什么这样拆
   *
   * 实测：纯字符相似度抓不到**值位替换**——`沙箱默认档是 policy` 与 `… 是 restricted` 的字符
   * Dice 只有 **0.64**（被换掉的英文词贡献了大量差异字符），于是"被推翻的旧事实无法替代"这个
   * 原始缺陷依旧存在。拆开后：骨架 `沙箱默认档是` 完全相同、值位 `{policy}` vs `{restricted}` 不同
   * ⇒ 一眼可判"骨架没变、值变了"。
   *
   * 中英混排 + 中文无分词是拆分的直接理由：ASCII 词元（含数字）当"值"，其余字符当"骨架"。
   * @param text 原始事实文本。
   * @returns 骨架字符集与值位词元表。
   */
  private static fingerprintOf(text: string): {
    readonly skeleton: ReadonlySet<string>;
    readonly values: readonly string[];
  } {
    const norm = MemoryExtractor.normalize(text);
    // **不依赖空格**：中文常把英文词粘在一起（"是policy"、"新事实A"），按空格切会得到空值位
    // （2026-10-03 实测教训：那会让值位恒为空 ⇒ 一切都被当成"重复"⇒ 新增事实被静默丢弃）。
    const values = norm.match(/[a-z0-9_]+/g) ?? [];
    return {
      skeleton: new Set([...norm.replace(/[a-z0-9_]/g, '').replace(/\s+/g, '')]),
      values: [...new Set(values)].sort(),
    };
  }

  /** 骨架相似度阈值：骨架 Dice ≥ 此值即认为"说的是同一件事（同一骨架）"。 */
  private static readonly SAME_THING_DICE = 0.85;

  /**
   * 值位是否逐字相同（两侧都已排序去重 ⇒ 可直接逐位比较）。
   * @param a 值位 A。
   * @param b 值位 B。
   * @returns 相同为 true。
   */
  private static valuesEqual(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((value, i) => value === b[i]);
  }

  /**
   * 判定新事实与**某一条既有事实**的关系（G9/M2 的核心启发式，确定性、无模型、离线可判）。
   *
   * ## 三态
   *
   * 1. `duplicate`（**不新增**）：骨架 Dice ≥ {@link SAME_THING_DICE} 且**值位相同**
   *    ⇒ 同一事实的改写（语序/虚词/标点变化，例如"项目用 pnpm 管理依赖" ↔ "项目的依赖用 pnpm 管理"）；
   *    或任一侧没有值位而骨架高度重合（退化表述，不新增噪声）。
   * 2. `supersede`（**新事实入库，旧事实置失效**）：骨架 Dice ≥ {@link SAME_THING_DICE}
   *    且两侧**都有**值位而**不同** ⇒ 骨架没变、值被改写（`policy` → `restricted`；`pnpm` → `npm`）。
   * 3. `distinct`（**两条都留**）：其余情形。
   *
   * ## 为什么第三个分支是"都留"
   *
   * 记忆的失败方向必须偏向"留下多余事实"：把两条其实不同的事实并成一条等于**静默丢信息**
   * （本仓最忌讳的形态）；多留一条只是噪声。故阈值偏保守，替代一律走 `expiresAt` 失效
   * （**不删除**，历史仍可查）。
   *
   * ## 已知边界（无模型时的硬限制，如实登记）
   *
   * **纯同义替换**（用词完全不同、骨架不重合）判不出来——例如骨架差异过大的两种说法会各自入库。
   * 判语义等价必须有模型；M1 的 A/B 判据也覆盖不了这一条（它测的是注入效果，不是语义）。
   * @param next 新事实的指纹。
   * @param prev 既有事实的指纹。
   * @returns 三态判定。
   */
  private static classifyAgainst(
    next: { readonly skeleton: ReadonlySet<string>; readonly values: readonly string[] },
    prev: { readonly skeleton: ReadonlySet<string>; readonly values: readonly string[] },
  ): 'duplicate' | 'supersede' | 'distinct' {
    if (next.skeleton.size === 0 && prev.skeleton.size === 0) {
      // 纯英文事实：骨架为空 ⇒ 只能用值位判等（相同即重复，不同则并存——无骨架可比，不臆断冲突）。
      return MemoryExtractor.valuesEqual(next.values, prev.values) ? 'duplicate' : 'distinct';
    }
    let shared = 0;
    for (const ch of next.skeleton) {
      if (prev.skeleton.has(ch)) shared += 1;
    }
    const dice = (2 * shared) / (next.skeleton.size + prev.skeleton.size);
    if (dice < MemoryExtractor.SAME_THING_DICE) {
      return 'distinct';
    }
    if (next.values.length === 0 || prev.values.length === 0) {
      return 'duplicate';
    }
    return MemoryExtractor.valuesEqual(next.values, prev.values) ? 'duplicate' : 'supersede';
  }
}
