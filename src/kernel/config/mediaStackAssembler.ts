import { gifFrames, RoutingFrameExtractor, videoFrames } from '../adapters/media/routingFrameExtractor.ts';
import { MediaConfigResolver } from './mediaConfigResolver.ts';
import type { MediaAnalysisConfig } from './mediaConfigResolver.ts';
import type { MediaStack } from '../../contracts/ports/media/mediaStack.ts';

export type { MediaStack } from '../../contracts/ports/media/mediaStack.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import { KernelEnv } from './kernelEnv.ts';

/**
 * 媒体抽帧栈装配器（组合根）。
 *
 * ## 为什么单独一层（而不是在工具构造处顺手套上）
 *
 * 媒体能力**按容器分流**，两条路的依赖完全不同：
 * - 动画 GIF ⇒ 纯 TypeScript 解码（零外部二进制，任何机器可用）；
 * - 视频 ⇒ 本机 ffmpeg（`ffmpeg` 抽帧 + `ffprobe`/stderr 探测元数据）。
 *
 * 路由先按格式选定实现，首次命中才装配。主会话和子会话共用同一个定位缓存与进程并发闸。
 *
 * ## 为什么不做「无 ffmpeg 就不装配」的开关
 *
 * 视频路径缺 ffmpeg 时，工具的失败信息是**可行动的**（说明怎么装、怎么配 `media.ffmpegPath`），
 * 而 GIF 路径与 ffmpeg 无关 —— 一律装配才能让「同一台机器上 GIF 可用、视频不可用」
 * 这件事由**运行时事实**说话，而不是由装配期猜测。
 *
 * ## 惰性
 *
 * 查询支持的格式不会加载解码器。GIF 不加载视频进程，视频不加载 GIF 编码器。
 */
export class MediaStackAssembler {
  /**
   * 装配媒体抽帧栈。
   *
   * @param config 媒体配置段（`AttestConfig.media`，可为 `undefined` = 全默认）。
   * @param env 环境变量表（缺省 `process.env`；`ATTESTKERN_FFMPEG_PATH` 等由定位器读取）。
   * @param processConcurrency 配置段覆盖的 ffmpeg 并发上限（`limits.media.processConcurrency`；
   *   未配置时由 `ATTESTKERN_MEDIA_PROCESS_CONCURRENCY`（宽松）或数据默认值决定）。
   * @returns 已装配的媒体栈（提取路由 + 收敛后的选项）。
   */
  public static assemble(
    config: MediaAnalysisConfig | undefined,
    env: Readonly<Record<string, string | undefined>> = KernelEnv.current(),
    processConcurrency?: number,
  ): MediaStack {
    const options = MediaConfigResolver.resolve(config, env);
    const concurrency = processConcurrency ?? runtimeLimits.resolve(undefined, env).media.processConcurrency;
    const createGif = async (): Promise<MediaStack['extractor']> => {
      const [{ GifFrameExtractor }, { FrameEncoder }] = await Promise.all([
        import('../adapters/media/gifFrameExtractor.ts'),
        import('../media/frameEncoder.ts'),
      ]);
      const encoder = new FrameEncoder(options.maxDimension, options.maxFrameBytes);
      return new GifFrameExtractor(options.maxInputBytes, encoder);
    };
    const createVideo = async (): Promise<MediaStack['extractor']> => {
      const { VideoFrameAssembly } = await import('../composition/videoFrameAssembly.ts');
      return VideoFrameAssembly.create(options, concurrency);
    };
    const defer = (
      format: Pick<MediaStack['extractor'], 'name' | 'supports'>,
      create: () => Promise<MediaStack['extractor']>,
    ): MediaStack['extractor'] => {
      let loaded: Promise<MediaStack['extractor']> | undefined;
      return {
        ...format,
        extract: async (request) => {
          request.signal?.throwIfAborted();
          loaded ??= create();
          const extractor = await loaded;
          request.signal?.throwIfAborted();
          return extractor.extract(request);
        },
      };
    };
    const extractor = new RoutingFrameExtractor([
      defer(gifFrames, createGif),
      defer(videoFrames, createVideo),
    ]);
    return { extractor, options };
  }
}
