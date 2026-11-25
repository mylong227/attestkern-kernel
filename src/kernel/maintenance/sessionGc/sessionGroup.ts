
/** 一个会话组：同一会话的 `.jsonl` 及其 sidecar（`.summary.json` 等）。 */
export interface SessionGroup {
  /** 会话文件基名（如 `sess_xxx.jsonl`）。 */
  readonly base: string;
  /** 所在目录（main 或 archive）。 */
  readonly dir: string;
  /** 组内全部文件路径。 */
  readonly files: readonly string[];
  /** 组内最大 mtime（毫秒）。 */
  readonly mtimeMs: number;
  /** 组总字节。 */
  readonly bytes: number;
}
