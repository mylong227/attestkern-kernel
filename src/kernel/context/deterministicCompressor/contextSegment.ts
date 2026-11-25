import type { SegmentKind } from "./segmentKind.ts";

/** 上下文分片。 */
export interface ContextSegment {
  readonly key: string;
  readonly kind: SegmentKind;
  readonly text: string;
}
