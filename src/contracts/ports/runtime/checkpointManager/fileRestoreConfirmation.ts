/** 可信宿主原样回传的本次选择。不提供给模型工具。 */
export interface FileRestoreConfirmation {
  readonly paths: readonly string[];
  readonly previewId: string;
}
