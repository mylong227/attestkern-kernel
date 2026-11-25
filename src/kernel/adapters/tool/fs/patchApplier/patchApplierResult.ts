
/** 单文件应用结果（向后兼容 {@link PatchApplier.apply}）。 */
export interface PatchApplierResult {
  /** 应用是否成功。 */
  readonly ok: boolean;
  /** 补丁目标文件（解析成功时提供）。 */
  readonly targetFile?: string | undefined;
  /** 应用后的新文件内容（成功时提供）。 */
  readonly newContent?: string | undefined;
  /** 失败原因（失败时提供）。 */
  readonly error?: string | undefined;
}
