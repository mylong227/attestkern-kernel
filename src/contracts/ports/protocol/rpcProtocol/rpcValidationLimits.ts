/** RPC 递归校验与代码生成的资源上限。 */
export interface RpcValidationLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxArrayItems: number;
}
