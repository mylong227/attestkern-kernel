/** 由受信宿主按本次预览独立给出的批准，过期时间为 Unix 毫秒。 */
export interface PluginUpgradeApproval {
  readonly digest: string;
  readonly expiresAt: number;
  readonly approvedPermissions: readonly string[];
}
