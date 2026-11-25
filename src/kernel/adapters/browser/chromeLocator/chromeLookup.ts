
/** 定位结果：命中给路径，未命中给「查过哪里」。 */
export interface ChromeLookup {
  /** 命中的可执行文件绝对路径；未命中为 null。 */
  readonly executable: string | null;
  /** 依序尝试过的候选（未命中时用于给出可执行的原因，命中时用于自证优先级）。 */
  readonly searched: readonly string[];
}
