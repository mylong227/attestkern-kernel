import type { MediaProcessRunner } from "../mediaProcessRunner.ts";
import type { PathBinaryResolver } from "../pathBinaryResolver.ts";

/** 定位器依赖。 */
export interface FfmpegLocatorOptions {
  /** 显式配置的 ffmpeg 路径（最高优先级；配错即报错，不静默回落）。 */
  readonly configuredFfmpegPath: string | undefined;
  /** 显式配置的 ffprobe 路径。 */
  readonly configuredFfprobePath: string | undefined;
  /** 环境变量表（读 `ATTESTKERN_FFMPEG_PATH` / `ATTESTKERN_FFPROBE_PATH`）。 */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 二进制解析器（PATH + 附加目录）。 */
  readonly resolver: PathBinaryResolver;
  /** 受控子进程执行器（验证可执行性）。 */
  readonly runner: MediaProcessRunner;
  /** 验证超时（毫秒）。 */
  readonly verifyTimeoutMs: number;
}
