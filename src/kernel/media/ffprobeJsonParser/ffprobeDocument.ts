import type { FfprobeStream } from "./ffprobeStream.ts";

/** ffprobe JSON 顶层形状。 */
export interface FfprobeDocument {
  readonly streams?: readonly FfprobeStream[];
  readonly format?: {
    readonly format_name?: string;
    readonly duration?: string;
    readonly nb_streams?: number;
  };
}
