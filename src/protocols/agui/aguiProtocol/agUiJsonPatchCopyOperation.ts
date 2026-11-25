
/** RFC 6902 `copy` 操作（类型面保留；映射器不产生）。 */
export interface AgUiJsonPatchCopyOperation {
  /** 操作码。 */
  readonly op: 'copy';
  /** 源 JSON Pointer。 */
  readonly from: string;
  /** 目标 JSON Pointer。 */
  readonly path: string;
}
