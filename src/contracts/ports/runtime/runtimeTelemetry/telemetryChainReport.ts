import type { TelemetryChainState } from "./telemetryChainReport/telemetryChainState.ts";
export type { TelemetryChainState } from "./telemetryChainReport/telemetryChainState.ts";

/**
 * 哈希链校验结果（R4/p01-3：`ok: boolean | null` 的语义二义已拆成**机读三态**）。
 *
 * ## 为什么不再是 `ok: boolean | null`
 * 旧契约里 `ok: null` 同时表示「旧格式未启用哈希链」与「链字段被整体抹除」：拥有遥测日志
 * 写权限的正是哈希链要防的那个角色——把每行的 `seq`/`prev`/`hash` 删掉（内容随便改）就
 * 从「篡改」降级为「不可校验」，哨兵把 `null` 读成健康。文件格式无法自证，因此**不可校验
 * 必须按不健康处理**，并由机读三态把「怎么不健康」分开：
 *  - `verified`：逐条 seq/prev/hash 全部复核通过；
 *  - `broken`：检出断链/篡改/缺字段（`brokenAt` + `reason`）；
 *  - `unverifiable`：没有任何可校验的链字段（旧格式或被整体剥除）。
 */
export interface TelemetryChainReport {
  /** 机读三态（单一真源；`ok`/`legacy`/`chainFieldsMissing` 都是它的投影）。 */
  readonly state: TelemetryChainState;
  /**
   * 链完整性布尔结论：**仅 `state === 'verified'` 为 true**。
   *
   * 为什么收紧掉 `null`：`unverifiable` 不是健康（哨兵不得读成绿）。旧读取方按 `ok === true`
   * 判健康时行为更保守（不可校验不再被当成「没事」），不会把坏链读成好链。
   */
  readonly ok: boolean;
  /**
   * 整份日志都不带链字段（旧格式，或被整体剥除——两者不可区分）。
   *
   * `true` 时 `state === 'unverifiable'`：调用方只能声明「不可验证」，绝不能声明「完整」。
   */
  readonly legacy: boolean;
  /** 至少一条记录缺链字段（部分剥除/混格式）：`state === 'broken'` 的机读标记。 */
  readonly chainFieldsMissing: boolean;
  /** 参与校验的条目数。 */
  readonly count: number;
  /** 首个断裂处 seq（`state === 'broken'` 时有值）。 */
  readonly brokenAt?: number | undefined;
  /** 断裂/不可校验原因（`verified` 时无值）。 */
  readonly reason?: string | undefined;
}
