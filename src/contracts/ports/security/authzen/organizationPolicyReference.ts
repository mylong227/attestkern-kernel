/** 只含可审计的发布身份。expiresAt 为 UTC Unix 毫秒，contentHash 是实际策略包 SHA-256。 */
export interface OrganizationPolicyReference {
  readonly id: string;
  readonly version: string;
  readonly source: 'host' | 'verified-bundle';
  readonly contentHash: string;
  readonly expiresAt: number;
}
