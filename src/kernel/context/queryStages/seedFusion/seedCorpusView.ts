import type { Spectrum } from "../../../../contracts/ports/util/spectrum.ts";

/** 种子阶段所需的语料切片（结构化子集）。 */
export interface SeedCorpusView {
  /** 每个符号的本征频谱（燧-3 频域召回），与 symbols 按索引一一对应。 */
  readonly symbolSpectra: readonly Spectrum[];
}
