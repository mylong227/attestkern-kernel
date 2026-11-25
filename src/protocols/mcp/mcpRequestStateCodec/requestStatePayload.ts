
/** 密封后的状态载荷。 */
export interface RequestStatePayload {
  /** 版本。 */
  readonly v: 1;
  /** 绝对过期时间（毫秒）。 */
  readonly exp: number;
  /** 绑定方法名。 */
  readonly method: string;
  /** 绑定请求参数摘要。 */
  readonly digest: string;
  /** 业务附加状态（live handler 提供，不得含 secret）。 */
  readonly data: unknown;
}
