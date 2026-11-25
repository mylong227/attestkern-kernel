
/** RFC 6902 `add` 操作：在 path 处插入 value。 */
export interface AgUiJsonPatchAddOperation {
  /** 操作码。 */
  readonly op: 'add';
  /** RFC 6901 JSON Pointer。 */
  readonly path: string;
  /** 插入值。 */
  readonly value: unknown;
}
