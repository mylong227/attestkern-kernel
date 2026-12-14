/** 单次校验游标。 */
export interface RpcValidationCursor {
  readonly path: string;
  readonly depth: number;
  readonly budget: { nodes: number };
  readonly additional: boolean;
}
