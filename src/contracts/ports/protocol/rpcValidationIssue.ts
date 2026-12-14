/** RPC 校验问题：机读字段路径 + 可读原因。 */
export interface RpcValidationIssue {
  readonly path: string;
  readonly message: string;
}
