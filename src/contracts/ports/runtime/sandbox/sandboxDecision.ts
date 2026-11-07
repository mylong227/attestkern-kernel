import type { SandboxDenialCategory } from './sandboxDenialCategory.ts';

/**
 * 沙箱裁决（2026-11-07 审计 P2：改为**判别联合**）。
 *
 * 旧形状 `{ allowed: boolean; reason?: string; category?: ... }` 让「拒绝但没原因/没分类」
 * 在类型层合法——调用方只能靠注释兜底。现在 `allowed:false` 必须同时给 `reason` 与
 * `category`，`allowed:true` 不允许携带误导性的拒绝字段。
 */
export type SandboxDecision =
  | {
      readonly allowed: true;
      /** 允许时的说明（可观测/诊断用；不构成安全承诺）。 */
      readonly reason?: string | undefined;
    }
  | {
      readonly allowed: false;
      /** 拒绝原因（人类可读、可行动）。 */
      readonly reason: string;
      /** 拒绝归类（G3）：路径越界/危险命令/网络/OS/其他，便于升级审批分流。 */
      readonly category: SandboxDenialCategory;
    };
