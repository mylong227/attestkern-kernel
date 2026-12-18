import type { RekorV2Transport } from './rekorV2Transport.ts';

/** Rekor v2 / SCITT 批量透明锚适配器的注入项（不绑定具体服务，不内置信任根）。 */
export interface RekorV2AnchorOptions {
  /** 批量提交端点（由宿主配置；内核不硬编码 URL）。 */
  readonly endpoint: string;
  /** 传输端口；缺省使用宿主全局 fetch。测试注入假传输，不需要网络。 */
  readonly transport?: RekorV2Transport;
}
