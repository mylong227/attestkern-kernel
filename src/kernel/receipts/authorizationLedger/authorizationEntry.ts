import type { AuthorizationToken } from "../../../contracts/ports/receipts/authorizationToken.ts";

/** 一行授权台账。 */
export type AuthorizationEntry =
  | { readonly kind: 'issue'; readonly token: AuthorizationToken }
  | { readonly kind: 'consume'; readonly authorizationId: string; readonly usedAt: string };
