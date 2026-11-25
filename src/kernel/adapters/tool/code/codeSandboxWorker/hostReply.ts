
/** 宿主 → 沙箱的回执。 */
export interface HostReply {
  readonly kind: 'result';
  readonly seq: number;
  readonly ok: boolean;
  readonly output?: string;
  readonly error?: string;
}
