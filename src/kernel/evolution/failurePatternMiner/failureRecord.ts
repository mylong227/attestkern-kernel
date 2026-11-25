
/**
 * 失败模式挖掘器（T4.3 · H3 · Harness Engineering）。
 *
 * 解决的问题：门禁/测试的失败记录散落各处、反复出现却无人归纳——同类失败以相同根因
 * 一犯再犯。挖掘器把失败记录**按签名聚类**（失败种类 × 模块域），频率超阈值的签名升格为
 * 「改进提案」；提案经采纳登记（带证据提交哈希）后进入已采纳台账，供回归对照。
 *
 * 与 TwistDiscoveryEngine 的分工：Twist 在**技能空间**做有界探索生成候选能力；
 * 本器在**失败空间**做归纳，产出「防再犯」类改进提案（门禁项/检测器/清单判据）。
 *
 * 确定性：聚类与提案排序均为纯规则（频次降序 → 首次出现序），同输入恒同提案集。
 *
 * @maturity L1 — 挖掘与采纳台账是真实机制；「≥1 条改进被采纳」由测试登记真实提交证据
 * @maturityEvidence tests/unit/failurePatternMiner.test.ts
 */

/** 一条失败记录（来自门禁/测试/eval 的原始失败）。 */
export interface FailureRecord {
  /** 失败种类（如 'gate:delta' / 'test:assert' / 'eval:passk'）。 */
  readonly kind: string;
  /** 发生位置（文件路径或用例名）。 */
  readonly location: string;
  /** 单行失败描述。 */
  readonly message: string;
}
