
/** 可选 YAML 解析器的最小结构（避免把可选依赖的类型带进构建硬依赖）。 */
export type YamlParse = (input: string) => unknown;
