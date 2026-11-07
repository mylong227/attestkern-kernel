import type { ModelAdapterId } from '../model/modelAdapterId.ts';

/**
 * 模型路由条目配置（底层适配器 + 模型名 + 可选定价）。
 *
 * 已从 `config/configFile.ts` 外迁到 ports/config：原文件退化为纯再导出桶，调用点零改动。
 * 2026-11-07 审计 P2：`adapter` 此前是裸 `string`，与 `MODEL_ADAPTER_IDS` 清单无类型关联。
 */
export interface ModelRouterEntryConfig {
  readonly model: string;
  /** 底层适配器类型（缺省 mock）；构造时复用既有的模型适配器逻辑。 */
  readonly adapter?: ModelAdapterId;
  /** 每千 token 定价（USD），least-cost 用。 */
  readonly pricing?: { readonly inputPer1k: number; readonly outputPer1k: number };
  /** 该 entry 能接受的最大上下文 token（by-context 用；缺省不限）。 */
  readonly maxContextTokens?: number;
}
