import type { AuthorizationProblemCode } from "./authorizationProblemCode.ts";

/** 消费结论。 */
export interface AuthorizationVerdict {
  readonly ok: boolean;
  readonly code?: AuthorizationProblemCode | undefined;
  readonly detail?: string | undefined;
}
