import type { MediaProbePort } from '../../../../contracts/ports/media/mediaProbe/mediaProbePort.ts';
import type { VideoFrameFormat } from "../../../../contracts/ports/media/mediaTypes/videoFrameFormat.ts";
import type { FfmpegLocator } from "../ffmpegLocator.ts";
import type { MediaProcessRunner } from "../mediaProcessRunner.ts";

/** stderr 上限由执行器内部统一设（`SpawnMediaProcessRunner`，256 KiB），此处不再重复声明。 */

/** 构造器参数。 */
export interface FfmpegFrameExtractorOptions {
  /** 二进制定位器（结果缓存）。 */
  readonly locator: FfmpegLocator;
  /** 受控子进程执行器。 */
  readonly runner: MediaProcessRunner;
  /** 元数据探测端口（仅在**需要时长**时使用）。 */
  readonly probe: MediaProbePort;
  /** 帧输出格式。 */
  readonly videoFormat: VideoFrameFormat;
  /** JPEG 质量（2–31，数值越小越清晰、体积越大）。 */
  readonly jpegQuality: number;
}
