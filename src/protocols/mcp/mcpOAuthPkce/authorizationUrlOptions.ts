
/** 授权 URL 参数。 */
export interface AuthorizationUrlOptions {
  readonly authorizationEndpoint: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly state: string;
  readonly scopes?: readonly string[] | undefined;
  /** RFC 8707 resource。 */
  readonly resource?: string | undefined;
}
