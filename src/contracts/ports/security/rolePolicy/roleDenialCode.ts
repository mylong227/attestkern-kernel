
/** 角色门禁的**可机读拒因码**（§12.1-4：拒绝路径必须能机读，不能只有一句人话）。 */
export type RoleDenialCode =
  | 'unknown-role'
  | 'tool-not-registered'
  | 'governance-tool'
  | 'mutating-denied'
  | 'not-in-allowlist';
