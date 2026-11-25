
/** RFC 6902 `test` 操作（类型面保留；映射器不产生）。 */
export interface AgUiJsonPatchTestOperation {
  /** 操作码。 */
  readonly op: 'test';
  /** RFC 6901 JSON Pointer。 */
  readonly path: string;
  /** 期望值。 */
  readonly value: unknown;
}
