import type { LongTermMemoryPort } from '../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryFact } from '../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { SkillPreapprovalPort } from '../../contracts/ports/security/skillPreapprovalPort.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';
import type { Skill } from '../../contracts/ports/skill/skill.ts';
import type { SkillRegistryPort } from '../../contracts/ports/skill/skillRegistryPort.ts';
import { SkillActivationPlanner } from '../skill/skillActivationPlanner.ts';
import { SkillSparsifier } from '../../foundation/skillSparsifier.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import { log as logger } from '../util/logger.ts';
import type { AppendOnlyEventLog } from './appendOnlyEventLog.ts';
import { RuntimeFlags } from './runtimeFlags.ts';
import { RetrievalPoisoningGate } from '../retrieval/retrievalPoisoningGate.ts';
import type { SessionInjectorDeps } from "./sessionInjector/sessionInjectorDeps.ts";
import type { SessionRecorder } from './sessionRecorder.ts';

/**
 * 长期记忆 primer 产物的内容特征前缀（与 `injectMemoryPrimer` 拼出的开场文本同源）。
 * 文案住在 `defaults/harness-texts.json#memory.primerMarker`，改渲染格式必须同步该键
 * （有单测钉住注入次数）。
 */

/** T5.4 技能稀疏化默认参数：预算 5 条，名字命中级（score ≥ 3）豁免预算。 */
const SKILL_SPARSE_MAX = 5;

/** 技能稀疏化的强命中下限（名字命中级）。 */
const SKILL_SPARSE_MIN_KEEP = 3;
export type { SessionInjectorDeps } from "./sessionInjector/sessionInjectorDeps.ts";

/**
 * 会话开场注入器：技能（命中才注入）+ 可选长期记忆 primer，**每会话只注入一次**（不是每回合）。
 *
 * ## 为什么必须判重（2026-09-19 实测缺陷）
 *
 * `resume`/`fork` 会先 `hydrate` 历史，而注入原先无条件执行 ⇒ 同一段技能指令在长会话里出现 N 次
 * （第 3 轮就有 3 份）。后果两层：① 上下文与 token 白烧（每轮多一份重复 system）；
 * ② 模型反复读到同样的「规则」，反而稀释注意力。
 *
 * ## 判据
 *
 * 技能按**逐条渲染文本**判重（`SkillRegistry.render` 的完整产物，同技能⇒同文本），
 * 保留每回合重新匹配的能力；primer 按内容特征前缀 {@link MEMORY_PRIMER_MARKER} 判重。
 *
 * primer 默认关闭（`ATTESTKERN_MEMORY_PRIMER=1` 才启用）：它会把跨会话 fact 拼成开场 system，
 * 模型常在首条回复照原文复述，对终端用户造成「被系统重复念」的噪声。
 *
 * 零侵入核心循环：只往 `SessionRecorder` 追加 system 事件，不改变既有执行流。
 */
export class SessionInjector {
  /** 技能注册表（缺省 = 不注入技能）。 */
  private readonly skills: SkillRegistryPort | undefined;
  /** 长期记忆端口（primer 数据来源）。 */
  private readonly longTermMemory: LongTermMemoryPort | undefined;
  private readonly memoryScopeId: string | undefined;
  /** 只注入可信记忆。 */
  private readonly trustedOnly: boolean;
  /** T5.4 技能稀疏化器（预算/豁免判据见 `SkillSparsifier`；确定性，无随机源）。 */
  private readonly sparsifier = new SkillSparsifier({
    maxSkills: SKILL_SPARSE_MAX,
    minKeepScore: SKILL_SPARSE_MIN_KEEP,
  });
  /** 多 skill 去重/预算/冲突规划（渲染后文本级）。 */
  private readonly planner: SkillActivationPlanner;
  /** 技能预授权台账（R7；缺省 undefined = 不登记，零行为变更）。 */
  private readonly skillPreapproval: SkillPreapprovalPort | undefined;
  /** 核心运维旋钮：组合根注入的快照（构造体内赋值）。 */
  private readonly flags: RuntimeFlagsPort;

  /**
   * @param deps 注入依赖（技能注册表与长期记忆端口，均可缺省）。
   */
  public constructor(deps: SessionInjectorDeps) {
    this.flags = RuntimeFlags.resolve(deps.flags);
    this.skills = deps.skills;
    this.longTermMemory = deps.longTermMemory;
    this.memoryScopeId = deps.memoryScopeId?.trim();
    this.trustedOnly = deps.trustedOnly === true;
    this.skillPreapproval = deps.skillPreapproval;
    const budget = deps.skillBudgetChars ?? this.flags.skillBudgetChars;
    this.planner = new SkillActivationPlanner(budget);
  }

  /**
   * 执行开场注入（技能 + 可选 primer）。
   * @param recorder 会话记录器（注入经其写为 system 事件）。
   * @param log 事件日志（resume/fork 时已 hydrate 历史，用于判重）。
   * @param prompt 本回合用户指令（技能匹配的输入）。
   * @param sessionId 会话 ID（记忆 primer 用它排除本会话刚沉淀的事实）。
   * @returns 无返回值。
   */
  public open(
    recorder: SessionRecorder,
    log: AppendOnlyEventLog,
    prompt: string,
    sessionId: string,
  ): void {
    // 技能：**每回合都按 prompt 重新匹配**，但逐条按渲染文本判重（见 injectSkills），
    // 故既不会重复堆同一段指令，也不会因「历史里已有技能」而漏掉本回合新命中的技能。
    const injected = this.injectSkills(recorder, prompt, log);
    // R7 预授权：登记**本回合保留的技能**（判重只防重复注入，指令仍在历史里生效）。
    // 台账未接线时零行为变更。
    this.skillPreapproval?.register(sessionId, injected);
    if (
      this.flags.memoryPrimerEnabled &&
      !SessionInjector.hasInjection(log, HarnessTexts.memory('primerMarker'))
    ) {
      this.injectMemoryPrimer(recorder, prompt, sessionId);
    }
  }

  /**
   * 按需注入命中技能（作为 system 事件进日志 → 投影进模型上下文）。
   *
   * 判据于 2026-10-02 由「字面子串」翻为「BM25 相关性」。翻默认依据是
   * `evals/skill-routing-ab.mjs` 的三道判据实测（真实语料 `defaults/skills/harness-core.json`，
   * 13 条面向本仓领域的技能 × 26 条自然语言改写探针 + 11 条陷阱查询）：
   *   ① 接线活性 + 跨查询敏感度 0.235 < 0.6（非常量偏置）；
   *   ② 假阳性分数下限：与正样本**等长同句式**的无关提示，其分数地板最高只到 12.42，
   *      而真命中得分中位数 21.23、22/26 条 GT 高于地板 ⇒ 地板**低于**真命中区间，不构成混淆
   *      （这条判据是新增的：没有它，「对什么提示都给技能」也能刷出高召回）；
   *   ③ 同预算配对 bootstrap + repeated 2-fold×20：**生产档**召回
   *      **26.9% → 92.3%**、**Δ +65.4pp、CI95 [46.15, 84.62]pp、留出折 0/40 为负**。
   * 代价已量化并接受：噪声 0.04 → 1.50 条/查询（纯 top-k 是 4.46，故取**相对阈值过滤档**），
   * 且**任意提示几乎总会注入恰好 1 条**（相对阈值不会剪掉第一名）——实测无关提示 1–3.45 条。
   * **诚实边界**：判据是路由命中率而非任务成功率；语料 13 条 < 本仓「n≥80 再判」的历史口径，
   * 本次是按**效应量**（+65.4pp 且 40/40 折一致）而非样本量下的判——口径已登记在看板。
   *
   * 2026-10-03：第一段由截断版 `selectForPrompt()` 改为**不截断**的 `rankForPrompt()`，
   * 使稀疏化的预算与强命中豁免判据重新有语义（见 `SkillSparsifier.sparsify` 的 JSDoc）。
   * @param recorder 会话记录器，命中的技能文本经其写为 system 事件。
   * @param prompt 用户 prompt，作为技能匹配的输入。
   * @param log 事件日志（含 hydrate 进来的历史）：用于判断某条技能文本是否已注入过。
   * @returns 本回合**保留**的技能（R7 预授权据此登记：判重只防重复注入文本，
   *   技能指令仍在历史里生效，故其 `allowed-tools` 必须继续有效）。
   */
  private injectSkills(
    recorder: SessionRecorder,
    prompt: string,
    log: AppendOnlyEventLog,
  ): readonly Skill[] {
    if (this.skills === undefined) {
      return [];
    }
    const matched = this.skills.rankForPrompt(prompt);
    const skills = this.skills;
    const sparse = this.sparsifier.sparsify(
      matched.map((hit) => hit.skill),
      prompt.toLowerCase(),
      new Map(matched.map((hit) => [hit.skill.name, hit.score])),
    );
    // 逐条判重（判重点是「保留每回合匹配」而非「一会话只算一次」）：同一条技能文本不重复注入，
    // 但任务转向后新命中的技能仍会注入——任务能力不因判重而丢。
    const seen = SessionInjector.injectedContents(log);
    const rendered = sparse.kept.map((skill) => ({
      skill,
      rendered: skills.render(skill),
      relevance: matched.find((hit) => hit.skill.name === skill.name)?.score ?? 0,
    }));
    const plan = this.planner.plan(rendered);
    if (plan.dropped.length > 0 || plan.conflicts.length > 0) {
      logger.debug('skill.activation', {
        kept: plan.kept.map((entry) => entry.skill.name),
        dropped: plan.dropped.map((entry) => entry.skill.name),
        duplicates: plan.duplicates,
        conflicts: plan.conflicts.map((item) => `${item.a}~${item.b}`),
      });
    }
    for (const entry of plan.kept) {
      if (seen.has(entry.rendered)) continue;
      recorder.system(entry.rendered);
    }
    // 预授权登记的是**本回合保留的技能**（而非本次新写入的文本）：判重只防重复注入，
    // 技能指令仍留在历史里生效，故其 `allowed-tools` 也必须继续生效；否则第 2 回合起
    // 「文本已注入 ⇒ 不重复写 ⇒ 预授权消失」，声明形同虚设。
    return plan.kept.map((entry) => entry.skill);
  }

  /**
   * 收集历史里已注入过的 system 文本（判重用的集合）。
   * @param log 事件日志
   * @returns 已注入的 system 文本集合（空串不计）
   */
  private static injectedContents(log: AppendOnlyEventLog): ReadonlySet<string> {
    const out = new Set<string>();
    for (const event of log.byType('system')) {
      const payload = event.payload as { content?: unknown } | null | undefined;
      const content = payload === null || payload === undefined ? undefined : payload.content;
      if (typeof content === 'string' && content !== '') out.add(content);
    }
    return out;
  }

  /**
   * 历史里是否已存在某类 system 注入（按内容的特征前缀判定）。
   *
   * 为什么用「内容前缀」而不是另加事件类型/字段：注入产物是对模型可见的 system 文本，其特征前缀
   * 就是它与其它 system 事件（如 repo-map 尾注）的区分点；新增事件类型会牵动事件 schema 与所有
   * 消费方（UI/持久化/审计），而本判定的唯一用途是「别重复注入」。
   * @param log 事件日志（resume/fork 时已 hydrate 历史）
   * @param marker 内容特征前缀（见 {@link MEMORY_PRIMER_MARKER}）
   * @returns 已存在同类注入则 true
   */
  private static hasInjection(log: AppendOnlyEventLog, marker: string): boolean {
    return log.byType('system').some((event) => {
      const payload = event.payload as { content?: unknown } | null | undefined;
      const content = payload === null || payload === undefined ? undefined : payload.content;
      return typeof content === 'string' && content.startsWith(marker);
    });
  }

  /**
   * 会话开始注入长期记忆 primer（#4.2 读取策略）：把跨会话沉淀的 durable fact
   * 以 system 事件注入开场上下文，使模型开工前先对齐既有偏好/约定/决策/坑。
   * 用开场 prompt 做相关性召回；无命中时退化为按重要度取 top-N，确保始终有基线对齐。
   * @param recorder 会话记录器，primer 文本经其写为 system 事件。
   * @param prompt 开场用户 prompt，作为相关性召回的查询文本。
   * @param sessionId 当前会话 ID，用于过滤本会话刚沉淀的事实（避免自指回灌）。
   * @returns 无返回值。
   */
  private injectMemoryPrimer(recorder: SessionRecorder, prompt: string, sessionId: string): void {
    const memory = this.longTermMemory;
    if (memory === undefined || memory.count === 0) {
      return;
    }
    // 不把本次会话刚沉淀的事实回灌进自身开场（避免自指噪声）。
    // 2026-10-28：**两个分支都必须过滤 `expiresAt`**——召回分支由 `TimeDecay` 过滤，
    // 但 fallback 分支直接读 `all()` 按 importance 取 top-5，此前把已被 supersede 的旧事实
    // 又灌回开场（冲突消解的成果在开场注入处被绕过）。失效率用与 `TimeDecay.isExpired`
    // 相同的 `<= now` 口径。
    const nowMs = Date.now();
    const injectable = (fact: MemoryFact): boolean =>
      (this.memoryScopeId === undefined || fact.scopeId === this.memoryScopeId) &&
      (fact.validAt === undefined || Date.parse(fact.validAt) <= nowMs) &&
      (fact.recordedAt === undefined || Date.parse(fact.recordedAt) <= nowMs) &&
      fact.sessionId !== sessionId &&
      (!this.trustedOnly || fact.trust !== 'untrusted') &&
      !SessionInjector.isExpired(fact, nowMs);
    const relevant = this.safeFacts(memory.recall(prompt, 5, this.memoryScopeId).filter(injectable), nowMs);
    const primer: readonly MemoryFact[] =
      relevant.length > 0
        ? relevant
        : this.safeFacts(memory.all(this.memoryScopeId).filter(injectable), nowMs)
            .slice()
            .sort((a, b) => b.importance - a.importance)
            .slice(0, 5);
    if (primer.length === 0) {
      return;
    }
    // 回灌口径（G9/M3，2026-10-03 第十四轮）：记忆只作**背景信息**，绝不作指令。
    // 原文案写的是"请在开工前**优先参考这些既有约定**"——那等于给记忆内容**指令权威**：一旦某条
    // 事实是被工具输出里的指使性文本污染进来的（见 `MemoryExtractorOptions.includeToolOutput` 的说明），
    // 它就会被后续每个会话当成"约定"照做。改为明确声明"不是指令、不代表当前意图、冲突以用户为准"，
    // 并对来源含工具输出的事实加显式警示。
    const lines = SessionInjector.renderMemoryFacts(primer);
    recorder.system(`${HarnessTexts.memory('primerHeader')}\n${lines}`);
  }

  /**
   * 事实是否已到失效时刻（与 `TimeDecay.isExpired` 同为 `<= now` 口径）。
   *
   * 为什么在 core 内联而不是 import `adapters/memory/timeDecay`：`core` 不能反向依赖 `adapters`
   * （`architectureGate` 铁律）。这段只有 4 行，重复成本远低于破层成本。
   * @param fact 记忆事实。
   * @param nowMs 当前时刻（毫秒）。
   * @returns 已失效返回 true；无 `expiresAt` 或时间无法解析视为未失效。
   */
  private static isExpired(fact: MemoryFact, nowMs: number): boolean {
    if (fact.expiresAt === undefined) return false;
    const expiresAt = Date.parse(fact.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt <= nowMs;
  }

  /** 记忆回灌前统一过检索期投毒闸门：墓碑/过期/注入丢弃；严格档同时拒不可信来源。 */
  private safeFacts(facts: readonly MemoryFact[], nowMs: number): readonly MemoryFact[] {
    const verdicts = RetrievalPoisoningGate.screen(
      facts.map((fact) => ({
        id: fact.id,
        text: fact.text,
        ...(fact.trust !== undefined ? { trust: fact.trust } : {}),
        ...(fact.expiresAt !== undefined ? { expiresAt: fact.expiresAt } : {}),
        ...(fact.tombstonedAt !== undefined ? { tombstonedAt: fact.tombstonedAt } : {}),
      })),
      { tier: 'memory', rejectUntrusted: this.trustedOnly },
      nowMs,
    );
    return facts.filter((_fact, index) => verdicts[index]?.keep === true);
  }

  /**
   * 渲染记忆事实行（**生产与判据共用**，避免测试自己复制一份渲染逻辑）。
   * @param facts 待渲染的事实
   * @returns 每行一条的文本
   */
  public static renderMemoryFacts(facts: readonly MemoryFact[]): string {
    return facts
      .map((fact) => {
        const topic =
          fact.topic === undefined || fact.topic === ''
            ? ''
            : HarnessTexts.memory('topicSuffix', { topic: fact.topic });
        const untrusted =
          fact.trust === 'untrusted' ? HarnessTexts.memory('untrustedLabel') : '';
        return HarnessTexts.memory('factLine', { untrusted, text: fact.text, topic });
      })
      .join('\n');
  }
}
