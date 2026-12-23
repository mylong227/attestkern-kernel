import type { MediaFrameExtractor } from '../../../../../contracts/ports/media/frameExtractor/mediaFrameExtractor.ts';
import type { ResolvedMediaOptions } from "../../../../../contracts/ports/media/resolvedMediaOptions.ts";

/** 构造参数。 */
export interface ViewMediaToolOptions {
  /** 工作区根目录（读取目标必须落在其内）。 */
  readonly workspaceRoot: string;
  /** 帧提取路由。 */
  readonly extractor: MediaFrameExtractor;
  /** 已解析的媒体选项（预算与超时）。 */
  readonly options: ResolvedMediaOptions;
}
