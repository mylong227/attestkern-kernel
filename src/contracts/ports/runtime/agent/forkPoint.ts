/** 仅允许宿主回传已读取的完整回合位置，序号单独不能证明历史身份。 */
export interface ForkPoint {
  readonly seq: number;
  readonly eventId: string;
  readonly prefixDigest: string;
}
