import type { RoutePrice } from '../model/routePrice.ts';
import type { RouterEntry } from '../model/routerEntry.ts';
import type { LegacyEntryPricing } from "./modelRouterEntryConfig/legacyEntryPricing.ts";

/**
 * 模型路由条目配置（底层适配器 + 模型名 + 可选定价）。
 *
 * 已从 `config/configFile.ts` 外迁到 ports/config：原文件退化为纯再导出桶，调用点零改动。
 * 2026-11-07 审计 P2：定价从「每千 token」的两字段内联形状收敛到统一的 {@link RoutePrice}
 *（每百万 token）——此前同一概念在配置面按千、在预算面按百万，换算散落在两处。
 */
export interface ModelRouterEntryConfig {
  readonly model: string;
  /** 仅声明该部署已验证的能力，变更部署时重新确认。 */
  readonly capabilities?: RouterEntry['capabilities'];
  /** 底层适配器类型（缺省 mock）；构造时复用既有的模型适配器逻辑。 */
  readonly adapter?: import('../model/modelAdapterId/modelAdapterId.ts').ModelAdapterId;
  /**
   * 厂商预设 id（如 `deepseek`）：给出时用预设补全 `adapter` 与 `baseUrl` 的缺省值。
   *
   * 为什么需要（2026-11-27 真机故障）：路由条目此前**只能**靠适配器环境变量取端点与凭据，
   * 于是「主配置已经用 `providerKeys` 配好 deepseek，路由条目写 `deepseek-flash`」这种完全
   * 合理的组合在启动期就 fail-closed（报缺 `OPENAI_API_KEY`，端点还会错误地指向 api.openai.com）。
   * 条目现在可以声明自己属于哪家厂商，端点随预设走，凭据由宿主从 `providerKeys` 物化进 `apiKey`。
   */
  readonly provider?: string;
  /** 显式端点（最高优先；覆盖厂商预设与适配器兜底，用于自建网关/私有化部署）。 */
  readonly baseUrl?: string;
  /**
   * 显式密钥（最高优先于环境变量）。
   *
   * **不要写进可提交的配置文件**：宿主应在装配期从 `providerKeys` / 凭据保险库物化后
   * 通过 `AttestConfig.modelRouter` 传入内存对象即可。
   */
  readonly apiKey?: string;
  /** 指定密钥环境变量名（缺省取适配器兜底在 `defaults/endpoints.json` 里声明的变量名）。 */
  readonly apiKeyEnv?: string;
  /**
   * 每百万 token 定价（USD），least-cost 用。
   *
   * 兼容：旧配置的 `{ inputPer1k, outputPer1k }` 仍被接受（读取时 ×1000 归一），
   * 见 {@link LegacyEntryPricing}；新配置应直接写 `inputPer1M` / `outputPer1M`。
   */
  readonly pricing?: RoutePrice | LegacyEntryPricing;
  /** 该 entry 能接受的最大上下文 token（by-context 用；缺省不限）。 */
  readonly maxContextTokens?: number;
}
export type { LegacyEntryPricing } from "./modelRouterEntryConfig/legacyEntryPricing.ts";
