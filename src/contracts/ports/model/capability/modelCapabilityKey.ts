/**
 * 能力矩阵的联合标识：协议由适配器承载，端点类型单列，提供商与模型版本精确到版本名。
 * 扩展适配器（测试 codec）的 `adapter` 是任意字符串，端点类型沿用适配器名。
 */
export interface ModelCapabilityKey {
  readonly adapter: string;
  readonly endpoint: string;
  readonly provider?: string | undefined;
  readonly model: string;
}
