import type Sharp from "sharp";

/** sharp 工厂类型（sharp 默认导出的可调用形态：`sharp(buffer) => Sharp 实例`）。 */
export type SharpFactory = typeof Sharp;
