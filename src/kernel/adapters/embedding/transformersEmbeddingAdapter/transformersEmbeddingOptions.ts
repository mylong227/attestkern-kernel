import type { DType } from "./dType.ts";
import type { EmbeddingModelPreset } from "./embeddingModelPreset.ts";
import type { TransformersModuleLoader } from "./transformersModuleLoader.ts";

/** 适配器选项。 */
export interface TransformersEmbeddingOptions {
  /**
   * 预设名（minilm / e5-*-v2）。与 `model` 二选一；都给时 `model` 优先（自定义 HF id）。
   * 默认 'minilm'。
   */
  readonly preset?: EmbeddingModelPreset | undefined;
  /**
   * 直接指定 HF 模型 id（覆盖 preset）。用于不在预设里的模型。
   * 注意：自定义 id 无法预知前缀模式，默认按 'none' 处理（不会注入 e5 前缀）。
   */
  readonly model?: string | undefined;
  /** 自定义模型维度（仅当用 `model` 覆盖且非 e5 预设时需要，e5 预设自带头维）。 */
  readonly dim?: number | undefined;
  /** 运行设备：cpu（Node 原生 onnxruntime，默认），webgpu 更快需支持。 */
  readonly device?: 'wasm' | 'webgpu' | 'cpu' | 'auto' | undefined;
  /** 量化：q8 默认（快、省内存）。 */
  readonly dtype?: DType | undefined;
  /**
   * 模型缓存目录（离线场景预置权重于此）。
   *
   * 该值会被写进 `env.cacheDir`（并同时作为管道选项 `cache_dir` 传入）——两者都要，
   * 理由见 {@link TransformersEmbeddingAdapter} 的 `getPipeline`：只传 `cache_dir` 时，
   * 库里「本地已下载文件的解析」仍走 `env.cacheDir` 默认值，离线复用**不生效**。
   */
  readonly cacheDir?: string | undefined;
  /** 仅用本地缓存、禁止联网下载（离线环境置 true）。 */
  readonly localFilesOnly?: boolean | undefined;
  /**
   * 模型下载源（镜像）主机地址，如 `https://hf-mirror.com`。
   *
   * **为什么必须有这个旋钮**：`@huggingface/transformers` 的 `env.remoteHost` 默认指向
   * `https://huggingface.co/`，且该库**不读** `HF_ENDPOINT` 环境变量（那是 Python 侧
   * `huggingface_hub` 的约定）⇒ 在无法直连 huggingface.co 的网络（如本沙箱、国内生产环境）里，
   * 该库只会静默超时，**没有任何配置手段能改**。缺此旋钮时语义检索在生产路径上不可达。
   * 归一化：自动补尾斜杠（拼 URL 用 `remoteHost + remotePathTemplate`）。
   *
   * 缺省 `undefined` ⇒ 沿用该库默认（huggingface.co），零行为变更。
   */
  readonly remoteHost?: string | undefined;
  /**
   * 动态加载 `@huggingface/transformers` 的接缝；生产缺省即真动态 import（见
   * {@link TransformersModuleLoader}）。仅供测试注入，业务方无需设置。
   */
  readonly loader?: TransformersModuleLoader | undefined;
}
