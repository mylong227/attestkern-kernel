
/** RFC 6902 `move` 操作（类型面保留；映射器不产生）。 */
export interface AgUiJsonPatchMoveOperation {
  /** 操作码。 */
  readonly op: 'move';
  /** 源 JSON Pointer。 */
  readonly from: string;
  /** 目标 JSON Pointer。 */
  readonly path: string;
}
