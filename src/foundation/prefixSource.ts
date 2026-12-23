/** 拼接来源说明只需要位置和原文，不依赖索引、信任或过期策略。 */
export interface PrefixSource {
  readonly sessionId: string;
  readonly seq: number;
  readonly role: string;
  readonly ts: string;
  readonly text: string;
}
