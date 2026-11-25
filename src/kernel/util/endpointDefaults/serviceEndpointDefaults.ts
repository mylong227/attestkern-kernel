
/** 单个服务端点（`defaults/endpoints.json` 的记录形状）。 */
export interface ServiceEndpointDefaults {
  /** 端点标识（调用方按此字面量取用；拼错即抛错，不会静默回落）。 */
  readonly id: string;
  /** 地址或地址模板（`{port}` 由调用方代入）。 */
  readonly url: string;
  /** 可覆盖该端点的环境变量名（缺省表示无 env 旋钮）。 */
  readonly env?: string;
  /** 维护说明。 */
  readonly notes?: string;
}
