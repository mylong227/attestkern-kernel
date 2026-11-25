import { type RepoMapPayloadPlan } from "../repoMapPayload.ts";

/** 已解析（env + opts 合流后）的纯 BM25 路径旋钮：既用于检索，也构成 memo 键。 */
export interface ResolvedRepoMapKnobs {
  readonly layered: boolean;
  readonly fileK: number;
  readonly symK: number;
  readonly rerank: boolean;
  readonly prf: boolean;
  readonly plan: RepoMapPayloadPlan | null;
}
