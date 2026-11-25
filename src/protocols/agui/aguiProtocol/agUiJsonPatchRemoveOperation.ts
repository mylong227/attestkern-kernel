
/** RFC 6902 `remove` 操作：删除 path 处的值。 */
export interface AgUiJsonPatchRemoveOperation {
  /** 操作码。 */
  readonly op: 'remove';
  /** RFC 6901 JSON Pointer。 */
  readonly path: string;
}
