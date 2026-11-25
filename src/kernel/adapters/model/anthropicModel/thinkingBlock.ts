
/** 思考块（扩展思考；signature 必须原样回传才能续接）。 */
export interface ThinkingBlock {
  readonly type: 'thinking';
  readonly thinking: string;
  readonly signature?: string;
}
