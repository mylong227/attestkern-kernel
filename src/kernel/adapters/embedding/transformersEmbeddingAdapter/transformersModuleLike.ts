
/**
 * `@huggingface/transformers` 中被本适配器消费的**最小面**（仅为可注入接缝而声明）。
 */
export interface TransformersModuleLike {
  /** 该库的全局环境（本适配器只写 `remoteHost` 镜像源与 `cacheDir` 缓存目录）。 */
  readonly env: { remoteHost: string; cacheDir: string };
  /** 创建特征抽取 pipeline。 */
  pipeline(task: string, model: string, opts: Record<string, unknown>): Promise<unknown>;
}
