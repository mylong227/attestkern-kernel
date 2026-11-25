
/** 私有源拒绝的**可机读拒因码**（§12.1-4）。 */
export type SkillSourceDenialCode =
  | 'read-failed'
  | 'manifest-missing'
  | 'signature-invalid'
  | 'untrusted-publisher'
  | 'unsigned-strict'
  | 'hmac-not-credential'
  | 'size-limit'
  | 'count-limit';
