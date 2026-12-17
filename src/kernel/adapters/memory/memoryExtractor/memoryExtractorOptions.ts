
/**
 * @beta
 * 蒸馏选项。
 */
export interface MemoryExtractorOptions {
  /** 由组合根提供的实际写入路径，供副作用门禁逐项裁决。 */
  readonly writeTargets?: readonly string[] | undefined;
  /** 持久游标；与长期记忆共用生命周期，重启后续取未消费事件。 */
  readonly cursorStore?: import('../../../../contracts/ports/memory/kv/kvPort.ts').KvPort | undefined;
  /** 每回合最多沉淀事实数（默认 8）。 */
  readonly maxFactsPerTurn?: number | undefined;
  /** 单回合文本上限（字符，默认 6000），超出截断避免喂爆上下文。 */
  readonly maxTranscriptChars?: number | undefined;
  /**
   * 是否把 `tool_result` 输出并入蒸馏文本（**默认 false ＝ 排除**，G9/M3 投毒闸）。
   *
   * ## 为什么默认排除（这不是保守，是修一条已确证的投毒链）
   *
   * `tool_result` 是**不可信内容**的天然载体（网页抓取、第三方命令输出、被读文件的内容都可能带
   * 指使性文本），而抽取提示**明确要求**记住"环境事实、踩过的坑"——那正是指令文本的最佳伪装位。
   * 一旦入库，`sessionInjector` 会以 **system 身份**把它回灌进后续每个会话。
   *
   * ⇒ 默认**不把工具输出喂给抽取器**：工具输出里的指令连"被蒸馏"的机会都没有。
   * 开启后（显式 opt-in）该回合抽出的事实被标 `trust: 'untrusted'`，回灌时带来源警示。
   */
  readonly includeToolOutput?: boolean | undefined;
  /** 是否允许把 agent 自身 assistant/system 输出送入蒸馏（默认 false，拒自我强化投毒）。 */
  readonly includeAssistantOutput?: boolean | undefined;
  /** 长期记忆强制作用域（与 FileLongTermMemory/租户路由同源）。 */
  readonly scopeId?: string | undefined;
  /**
   * 可替换时钟（毫秒，默认 `Date.now`）：`createdAt` 与冲突替代 `expiresAt` 的时间源。
   *
   * 为什么是个缝（PROJECT_BOARD §8.0）：`supersede` 把旧事实的 `expiresAt` 置为**调用时刻**
   * （零余量），判据若在替代前采样"现在"再用 `expiresAt > now` 过滤，毫秒跨界时"已失效"与
   * "仍留存"两条断言会互相打架——并行全量跑偶发假红。判据注入受控时钟把失效边界钉到
   * 固定时刻，判据恢复确定性（偶发假红与偶发假绿同样是缺陷，`CODE_STANDARD.md` §11.3）。
   */
  readonly now?: () => number;
}
