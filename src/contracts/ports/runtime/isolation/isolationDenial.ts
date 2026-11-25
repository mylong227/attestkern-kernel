import type { IsolationLevel } from "../../capability/isolationLevel.ts";

/** 拒绝原因（可机读的少数枚举 + 人类可读一句）。 */
export interface IsolationDenial {
  /** 拒因分类。 */
  readonly code:
    | 'level-unavailable'
    | 'payload-unsupported'
    | 'downgrade-not-allowed'
    | 'timeout'
    | 'trap'
    | 'escape';
  /** 可行动的原因说明（进日志与拒装报告）。 */
  readonly reason: string;
  /** 被请求的档位。 */
  readonly level: IsolationLevel;
}
