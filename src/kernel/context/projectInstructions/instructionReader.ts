
/** 文件读取器（可注入，测试无需 mock 全局 fs）。 */
export type InstructionReader = (path: string) => Promise<string>;
