
/** 已解析的一帧。 */
export interface WsParsedFrame {
  /** 是否为消息的最后一帧。 */
  readonly fin: boolean;
  /** 帧 opcode（数据帧 0x1/0x2/0x0，控制帧 0x8/0x9/0xa）。 */
  readonly opcode: number;
  /** 载荷（已解掩码）。 */
  readonly payload: Buffer;
}
