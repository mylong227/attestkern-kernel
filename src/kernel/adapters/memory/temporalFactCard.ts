/**
 * @beta
 * 记忆时间图的事实卡：一条 `subject-predicate-object` 三元组 + 时间有效区间 + 信任标注。
 *
 * 一条 `MemoryFact` 至多对应一张卡：从 `fact.text` 用**确定性规则**抽出三元组，抽不出就不建卡。
 * 语义边界（别读成「语义图谱」）：这是规则抽取，**不是 LLM 语义解析**——同义改写、代词回指、
 * 中文关系句（「项目使用 pnpm」）都抽不出来；抽不出时**静默跳过**、不产生边，
 * 因而不会污染召回（无图命中时仍走原 BM25 路径）。
 */
export interface TemporalFactCard {
  /** 来源事实 id（`MemoryFact.id`）。 */
  readonly factId: string;
  /** 归一化主语（小写、去冠词/标点、折叠空白）。 */
  readonly subject: string;
  /** 归一化谓词（`is` / `use` / `require` / `prefer` / `own` / `->`）。 */
  readonly predicate: string;
  /** 归一化宾语。 */
  readonly object: string;
  /** 原始事实文本（诊断用；召回打分只看 s/p/o）。 */
  readonly text: string;
  /** 生效时刻（毫秒）：优先 `validAt`（世界何时为真），回落 `createdAt`，再回落 ingest 墙钟。 */
  readonly validFrom: number;
  /**
   * 失效时刻（毫秒）：被**同主语 + 同谓词**的新事实取代时置为新事实的 `validFrom`；
   * `undefined` ＝ 仍有效（未被取代）。
   */
  readonly validTo: number | undefined;
  /**
   * 双时态「得知时刻」（毫秒，R10）：内核记录该事实的时刻（`recordedAt` 回落 `createdAt`，
   * 再回落 ingest 墙钟）。与 `validFrom`（世界何时为真）正交：时点召回按 `validFrom/validTo`
   * 判「当时为真吗」，审计按 `recordedAt` 判「内核何时知道」。
   */
  readonly recordedAt: number;
  /** 信任标注（`MemoryFact.trust` 缺省按 `trusted`）。 */
  readonly trust: 'trusted' | 'untrusted';
  /** 事实自身失效时刻（毫秒）：由 `expiresAt` 解析；`undefined` ＝ 不过期。 */
  readonly expiresAt: number | undefined;
}
