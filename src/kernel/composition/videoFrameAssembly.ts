import type { MediaStack } from '../../contracts/ports/media/mediaStack.ts';
import { FfmpegFrameExtractor } from '../adapters/media/ffmpegFrameExtractor.ts';
import { FfmpegLocator } from '../adapters/media/ffmpegLocator.ts';
import { FfmpegStderrMediaProbe } from '../adapters/media/ffmpegStderrMediaProbe.ts';
import { FfprobeMediaProbe } from '../adapters/media/ffprobeMediaProbe.ts';
import { MediaProbeChain } from '../adapters/media/mediaProbeChain.ts';
import { PathBinaryResolver } from '../adapters/media/pathBinaryResolver.ts';
import { BinaryPathEnvironment } from '../adapters/media/binaryPathEnvironment.ts';
import { BoundedMediaProcessRunner } from '../adapters/media/boundedMediaProcessRunner.ts';
import { SpawnMediaProcessRunner } from '../adapters/media/spawnMediaProcessRunner.ts';

/** 二进制定位验证超时（毫秒）：`-version` 是毫秒级动作，10s 已是极宽松上界。 */
const VERIFY_TIMEOUT_MS = 10_000;

/** 只在请求视频抽帧时装配探测链和共用的有界进程执行器。 */
export class VideoFrameAssembly {
  public static create(options: MediaStack['options'], concurrency: number): MediaStack['extractor'] {
    // 并发闸：裸 spawn 对并发无上限，多 agent 并发抽视频会同时拉起任意多个 ffmpeg；
    // 包一层有界执行器，超过上限的请求排队，前面的进程退场后 FIFO 补位。
    const runner = new BoundedMediaProcessRunner(new SpawnMediaProcessRunner(), concurrency);
    const locator = new FfmpegLocator({
      configuredFfmpegPath: options.ffmpegPath,
      configuredFfprobePath: options.ffprobePath,
      env: options.env,
      resolver: new PathBinaryResolver(
        new BinaryPathEnvironment().optionsFor(options.env, options.extraSearchPaths),
      ),
      runner,
      verifyTimeoutMs: VERIFY_TIMEOUT_MS,
    });
    // 探测链顺序即优先级：ffprobe JSON 字段最全；它不可用时退化到解析 `ffmpeg -i` 的 stderr。
    const probe = new MediaProbeChain([
      new FfprobeMediaProbe(locator, runner),
      new FfmpegStderrMediaProbe(locator, runner),
    ]);
    return new FfmpegFrameExtractor({
      locator,
      runner,
      probe,
      videoFormat: options.videoFormat,
      jpegQuality: options.jpegQuality,
    });
  }
}
