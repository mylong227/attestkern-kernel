
/** 融合阶段选项。 */
export interface FusionOptions {
  /** 图扩散（实测在本语料上净负面，默认关，仅供评测开启）。 */
  readonly graph: boolean;
  /** 层化图软融合（第三路，默认关，仅供评测开启）。 */
  readonly layered: boolean;
}
