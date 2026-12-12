/**
 * 单个晋升者的尝试结果（`EvolutionKernel.applyPromotion` 的裁决单位）。
 *
 * 用判别式而不是布尔 + 旁路变量：失败时**归因**（入账失败 / 应用失败 / 补偿失败）必须与
 * 事实同源，不能靠「另一个字段猜」（旧实现 `compensated` 先置真再回滚，失败也宣称已恢复）。
 */
export type PromotionAttemptResult =
  | { readonly kind: 'promoted' }
  | {
      readonly kind: 'failed';
      /** 写进 verdict 的可读理由（含机读码）。 */
      readonly reason: string;
      /** 本批补偿状态：`none` = 无需补偿；`restored` = 回滚成功；`restore-failed` = 未恢复。 */
      readonly compensation: 'none' | 'restored' | 'restore-failed';
    };
