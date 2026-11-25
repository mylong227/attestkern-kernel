
/** RFC 6902 `replace` 操作：用 value 替换 path 处的值。 */
export interface AgUiJsonPatchReplaceOperation {
  /** 操作码。 */
  readonly op: 'replace';
  /** RFC 6901 JSON Pointer。 */
  readonly path: string;
  /** 替换值。 */
  readonly value: unknown;
}
