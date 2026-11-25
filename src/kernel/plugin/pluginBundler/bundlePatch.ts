
/**
 * @beta
 * 补丁层条目：对运行时 config 的 key 级覆盖。
 */
export interface BundlePatch {
  readonly key: string;
  readonly value: unknown;
}
