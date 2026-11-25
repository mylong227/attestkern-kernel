import type { QueryRewriteRequest } from "./queryRewriterPort/queryRewriteRequest.ts";
export type { QueryRewriteRequest } from "./queryRewriterPort/queryRewriteRequest.ts";
export type { QueryRewriteResult } from "./queryRewriterPort/queryRewriteResult.ts";

import type { QueryRewriteResult } from "./queryRewriterPort/queryRewriteResult.ts";

/** 查询改写端口（可插拔；实现必须 fail-closed——任何异常回退原查询，绝不抛错上抛）。 */
export interface QueryRewriterPort {
  /** 端口名（诊断呈现用）。 */
  readonly name: string;
  /**
   * 改写一次查询。
   * @param request 改写请求。
   * @returns 改写结论（query 恒非空——回退保证）。
   */
  rewrite(request: QueryRewriteRequest): Promise<QueryRewriteResult>;
}
