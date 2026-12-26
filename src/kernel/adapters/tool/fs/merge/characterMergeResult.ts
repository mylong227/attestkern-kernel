
export interface CharacterMergeResult {
  /** 是否干净合并（无冲突）。 */
  readonly ok: boolean;
  /** 合并结果（仅 ok=true 时有意义）。 */
  readonly content: string;
}
