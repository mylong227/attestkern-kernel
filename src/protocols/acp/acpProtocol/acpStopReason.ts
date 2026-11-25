
/** ACP 结束原因（session/prompt 的 result.stopReason）。 */
export type AcpStopReason =
  'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';
