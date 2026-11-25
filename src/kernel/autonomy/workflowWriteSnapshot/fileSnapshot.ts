
/** 单文件快照。 */
export interface FileSnapshot {
  readonly path: string;
  readonly existed: boolean;
  /** 原始字节（2026-11-11 审计 P2：不按 utf8 解码——二进制写集被 utf8 替换成 U+FFFD 后回滚会写回损坏内容）。 */
  readonly content?: Buffer | undefined;
}
