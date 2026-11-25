import type { TransformersModuleLike } from "./transformersModuleLike.ts";

/**
 * 动态加载 `@huggingface/transformers` 的接缝（生产缺省为真动态 import）。
 *
 * 暴露该接缝的唯一目的：让**冷启动与预热**能在**离线**下被单测钉住——否则验证 `preload()`
 * 就必须真下载 2.2GB 依赖与模型权重（这正是 L5 长期未落地的原由）。
 */
export type TransformersModuleLoader = () => Promise<TransformersModuleLike>;
