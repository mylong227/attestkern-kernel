import { z } from 'zod';

import { DEFAULT_SOFT_RATIO } from '../../adapters/model/api/budget.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

/**
 * 成本预算配置切片（阶段 1 第二条垂直链）。
 *
 * 默认值与区间只在本 schema 定义一次：
 * - 软阈值默认 0.8（原 `DEFAULT_SOFT_RATIO`，由本 schema 引用，装配器不再 `??`）；
 * - 越硬预算行为默认 `fail`（原 `costBudgetOnExceed !== 'warn'` 的等价缺省）；
 * - 硬预算/回合信封必须是正数，软阈值落在 (0,1]（>1 不再被静默压回 0.8）。
 *
 * 未知键 fail-closed；本切片不读 env、不读文件，纯解析。
 */
export const costBudgetOnExceedSchema = z.union([
  z.enum(['fail', 'warn']),
  z.strictObject({ mode: z.literal('fail'), pendingLimit: z.int().min(1).max(65_536) }),
]);

/** 成本预算切片 schema（strictObject：未知键直接拒绝）。 */
export const costBudgetSchema = z.strictObject({
  costBudgetUsd: z.number().positive().optional(),
  turnCostEnvelopeUsd: z.number().positive().optional(),
  costBudgetSoftRatio: z
    .number()
    .gt(0, '必须落在 (0,1]：软阈值须为正数')
    .max(1, '必须落在 (0,1]：>1 此前会被静默压回 0.8——钱安全旋钮不接受静默改值')
    .default(DEFAULT_SOFT_RATIO),
  costBudgetOnExceed: costBudgetOnExceedSchema.default('fail'),
});

/** 成本预算切片实例（唯一解析入口；env 键目前无，保留声明位供后续 env 链迁移）。 */
export const costBudgetSlice = new ConfigSlice(
  'costBudget',
  'model-access',
  costBudgetSchema,
  [],
  ['costBudgetUsd', 'turnCostEnvelopeUsd', 'costBudgetSoftRatio', 'costBudgetOnExceed'],
);
