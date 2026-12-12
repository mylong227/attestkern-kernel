/**
 * 遥测链的机读三态（R4/p01-3）。
 *
 * - `verified`：逐条 seq/prev/hash 复核通过（唯一可称为「健康」的态）；
 * - `broken`：检出断链/篡改/缺字段；
 * - `unverifiable`：文件里没有任何可校验的链字段（旧格式或被整体剥除）。**不是健康**。
 */
export type TelemetryChainState = 'verified' | 'broken' | 'unverifiable';
