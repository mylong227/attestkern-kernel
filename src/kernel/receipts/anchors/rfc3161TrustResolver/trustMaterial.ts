import type { KeyObject } from "node:crypto";

/** 信任输入解析结果。 */
export interface TrustMaterial {
  readonly key: KeyObject;
  readonly fingerprint: string;
}
