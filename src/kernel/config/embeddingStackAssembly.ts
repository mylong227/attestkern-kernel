import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PackageRootLocator } from '../util/api/defaults.ts';
import { SemanticRecallConfigValidator } from './semanticRecallConfigValidator.ts';
import { TransformersEmbeddingAdapter, DiskCachedEmbeddingAdapter } from '../context/install/embeddings.ts';
import type { EmbeddingPort } from '../../contracts/ports/model/embedding/embeddingPort.ts';
import type { SemanticRecallConfig } from '../../contracts/ports/config/semanticRecallConfig.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { log } from '../util/api/logging.ts';
import { KernelEnv } from './kernelEnv.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';

/**
 * 嵌入栈装配（R7 上帝类收口，从 `ConfigFactory` 按职责缝外移）：语义召回的
 * **适配器构造 + 三级缓存目录解析**——模型权重缓存 / 向量落盘缓存 / 可选覆盖目录。
 *
 * 职责单一：只管「嵌入端口怎么构造、缓存放哪里」；配置段的语义（何时构造）
 * 由 `SemanticRecallConfigValidator.requested` 单一真源判定（M61）。
 * 行为不变承诺：装配体逐字搬迁（`ConfigFactory.*` → 本类），既有测试为准。
 */
export class EmbeddingStackAssembly {
  public constructor(
    private readonly ensureDirectory: (path: string) => void,
    private readonly environment: () => NodeJS.ProcessEnv,
    private readonly packageRootLocator: Pick<PackageRootLocator, 'locate'> = new PackageRootLocator(),
  ) {}

  /** 请求档位与实际端口一起返回。适配器构造失败时仍保留请求档位，供能力报告标出降级。 */
  public assemble(config: SemanticRecallConfig | undefined, env: Readonly<NodeJS.ProcessEnv>) {
    const requested = SemanticRecallConfigValidator.requested(config, env);
    const semanticRecall = Object.freeze({ mode: requested ? 'on' as const : 'off' as const });
    return { semanticRecall, embedding: requested ? this.createEmbeddingPort(env) : undefined };
  }

  /** 单独装配嵌入端口与完整启动走相同的模式选择。 */
  public buildEmbeddingPort(config?: SemanticRecallConfig): EmbeddingPort | undefined {
    return this.assemble(config, this.environment()).embedding;
  }

  /**
   * 构造语义嵌入端口（U3 混合检索），并按需触发 L5 预热。
   *
   * 模型权重缓存缺省收编进包根下 `third-party/model-cache`（2026-10-02 盘点：
   * 权重属第三方资产，按功能归位；原先未设 env 时落到 HF 家目录默认，
   * 换机/清理即失效且位置不可预测）。可用 `ATTESTKERN_EMBEDDING_CACHE_DIR` 指回任意位置
   * （如 HF 家目录缓存）。包根定位失败时退回 `undefined`（HF 库默认），不让缓存
   * 位置问题阻断能力本身。
   *
   * ## 向量落盘（2026-10 收尾项：语义索引落盘）
   *
   * 返回的端口再包一层 {@link DiskCachedEmbeddingAdapter}，把**按文本粒度**的向量持久化到
   * 包根 `third-party/vec-cache`（`ATTESTKERN_VEC_CACHE` 可覆盖）。语义索引本身在本进程内是懒建的，
   * 而它最贵的部分就是嵌入编码；把向量落盘后，进程重启、换旋钮都不会重付整份编码成本
   * （符号文本逐字不变 ⇒ 直接命中）。缓存不可写时降级为纯内存，**绝不让缓存问题变成功能故障**。
   *
   * @returns 嵌入端口；适配器构造失败时返回 undefined。
   */
  private createEmbeddingPort(env: Readonly<NodeJS.ProcessEnv>): EmbeddingPort | undefined {
    let adapter: TransformersEmbeddingAdapter;
    try {
      adapter = new TransformersEmbeddingAdapter({
        cacheDir: env[ENV.embeddingCacheDir] ?? this.defaultModelCacheDir(),
        localFilesOnly: env[ENV.embeddingOffline] === '1',
        // 模型下载源：`ATTESTKERN_HF_ENDPOINT` 优先、回落 `HF_ENDPOINT`（见 resolveRemoteHostFromEnv）。
        // 此前**只有评测脚本**（evals/recall-*-real.mjs）自行设 `env.remoteHost`，生产装配路径
        // 没有任何旋钮 ⇒ 无法直连 huggingface.co 的网络上语义检索**必然不可达**——典型的
        // 「基准脚本绕过装配层给假绿灯」（缺陷形态④）。此处补齐生产入口，使该能力可真正部署。
        // 未配置时为 undefined ⇒ 沿用该库默认源，零行为变更。
        remoteHost: TransformersEmbeddingAdapter.resolveRemoteHostFromEnv(env),
      });
    } catch (error) {
      // M61 降档链：构造失败 ⇒ BM25-only 照常 + 告警；哨兵 context 分区如实报
      // SEMANTIC_RECALL_DEGRADED（requested && !active），不静默假装语义在位。
      log.warn('embedding.adapter.constructFailed', {
        reason: `语义召回嵌入适配器构造失败，降档为 BM25-only（哨兵 context 分区如实呈现）`,
        detail: ErrorMessage.of(error),
      });
      return undefined;
    }
    if (TransformersEmbeddingAdapter.shouldPreloadEmbedding(env)) {
      // L5 预热：把冷启动成本从「首个用户查询」提前到「启动后、接流量前」。
      // **刻意不 await**：装配是同步路径，预热不得阻塞启动；失败由 preload() 自身兜成
      // `{ok:false}` 并落观测（契约保证不抛错），可用性判断仍由首次真实 embed 的 fail-closed 决定。
      void adapter.preload();
    }
    const vecCacheDir = this.resolveVectorCacheDir(env[ENV.vecCache]);
    if (vecCacheDir === undefined) {
      // 解析不到可写目录 ⇒ 诚实退化为纯内存缓存（本地 .f32 缓存文件更大、更易超配额）。
      return adapter;
    }
    return new DiskCachedEmbeddingAdapter({
      inner: adapter,
      cacheDir: vecCacheDir,
      // 缓存文件按模型分名：同目录下换模型不互相覆盖（键里也含模型身份，双重保险）。
      cacheName: `embedding-${String(adapter.dim)}`,
    });
  }

  /**
   * 解析模型权重缓存缺省目录：包根下 `third-party/model-cache`（存在则建目录后返回）。
   *
   * 包根经 `PackageRootLocator.locate`（package.json + defaults/ 双锚点）向上定位，
   * 对源码仓与 npm 安装形态同一语义。定位失败（异常布局）返回 `undefined`——
   * 调用方退回 HF 库默认缓存，不让缓存位置问题阻断能力本身。
   *
   * @returns 缓存目录绝对路径；包根不可定位时为 `undefined`。
   */
  private defaultModelCacheDir(): string | undefined {
    return this.defaultThirdPartyDir('model-cache', 'embedding.cacheDir.resolveFailed');
  }

  /**
   * 解析**语义向量缓存**缺省目录：包根下 `third-party/vec-cache`。
   *
   * 与模型权重分开：权重是「下载来的第三方资产」，向量是「我们算出来的派生数据」，
   * 二者生命周期与清理策略都不同（前者删了要重新下载，后者删了只需重算）。
   * `ATTESTKERN_VEC_CACHE` 可覆盖到任意可写位置。
   *
   * @returns 目录绝对路径；包根不可定位时为 `undefined`（调用方退化为纯内存缓存）。
   */
  private defaultVectorCacheDir(): string | undefined {
    return this.defaultThirdPartyDir('vec-cache', 'embedding.vecCacheDir.resolveFailed');
  }

  /**
   * 解析包根下 `third-party/<name>` 缓存目录并按需创建。
   * @param name 子目录名（按功能划分，见 `docs/THIRD_PARTY_ASSETS.md`）。
   * @param warnEvent 定位/创建失败的告警事件名（便于按来源定位）。
   * @returns 目录绝对路径；包根不可定位或创建失败时为 `undefined`。
   */
  private defaultThirdPartyDir(name: string, warnEvent: string): string | undefined {
    try {
      const moduleDir = dirname(fileURLToPath(import.meta.url));
      const packageRoot = this.packageRootLocator.locate(moduleDir);
      const cacheDir = join(packageRoot, 'third-party', name);
      this.ensureDirectory(cacheDir);
      return cacheDir;
    } catch (error) {
      log.warn(warnEvent, {
        reason: ErrorMessage.of(error),
      });
      return undefined;
    }
  }

  /**
   * 解析向量缓存目录（`ATTESTKERN_VEC_CACHE` 覆盖 > 包根 `third-party/vec-cache`）。
   * @returns 可写目录绝对路径；两者都不可用时为 `undefined`（退化为纯内存缓存）。
   */
  private resolveVectorCacheDir(configured: string | undefined): string | undefined {
    if (configured !== undefined && configured.trim() !== '') {
      try {
        this.ensureDirectory(configured);
        return configured;
      } catch (error) {
        log.warn('embedding.vecCacheDir.configuredUnusable', {
          dir: configured,
          reason: ErrorMessage.of(error),
        });
        return undefined;
      }
    }
    return this.defaultVectorCacheDir();
  }
}

export const embeddingStackAssembly = new EmbeddingStackAssembly(
  (path) => mkdirSync(path, { recursive: true }),
  () => KernelEnv.current(),
);
