
/** 会话生命周期能力（只声明本端真正实现的方法；空对象 = 支持）。 */
export interface AcpSessionCapabilities {
  /** session/list 可用。 */
  readonly list?: Record<string, never>;
  /** session/resume 可用。 */
  readonly resume?: Record<string, never>;
  /** session/close 可用。 */
  readonly close?: Record<string, never>;
  /** session/delete（本端不实现）。 */
  readonly delete?: Record<string, never>;
  /** additionalDirectories（本端接受但忽略，不声明）。 */
  readonly additionalDirectories?: Record<string, never>;
}
