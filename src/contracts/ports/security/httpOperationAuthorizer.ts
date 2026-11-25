import type { HttpAuthorizationRequest } from './httpAuthorizationRequest.ts';
import type { HttpOperation } from './httpOperation.ts';

/** The host authenticates the caller and authorizes this exact operation. */
export type HttpOperationAuthorizer = (
  request: HttpAuthorizationRequest, operation: HttpOperation,
) => boolean | Promise<boolean>;
