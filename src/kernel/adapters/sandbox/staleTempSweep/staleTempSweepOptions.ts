/** 陈旧临时工件清扫选项（`StaleTempSweep` 的构造参数）。 */
export interface StaleTempSweepOptions {
  /** 待扫描目录。 */
  readonly root: string;
  /** 文件名/目录名前缀。 */
  readonly prefix: string;
  /** 超过该年龄（毫秒）视为残留。 */
  readonly ageMs: number;
  /** 单次最多检查的候选数（bounded：异常巨大的目录不拖慢构造）。 */
  readonly limit: number;
  /** 候选类型：文件（windows-native 命令文件）或目录（seatbelt profile 目录）。 */
  readonly kind: 'file' | 'directory';
}
