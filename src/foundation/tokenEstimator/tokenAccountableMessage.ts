
/** 记账所需的最小消息形状：`ModelMessage` 的结构子集，纯 `{ content }` 也满足。 */
export interface TokenAccountableMessage {
  /** 消息正文（wire 层必发）。 */
  readonly content: string;
  /** 思考模式回传的推理文本（DeepSeek 思考模式**硬性要求**回传，故确实占请求体）。 */
  readonly reasoningContent?: string | undefined;
  /** 助手回合携带的工具调用（id / 名称 / 参数都会序列化进 wire）。 */
  readonly toolCalls?:
    | readonly {
        readonly id?: string | undefined;
        readonly name: string;
        readonly arguments: Record<string, unknown>;
      }[]
    | undefined;
  /** 随消息附带的图像（只记**信封**文本，不记二进制载荷，理由见 {@link TokenEstimator.accountableText}）。 */
  readonly images?:
    | readonly {
        readonly url?: string | undefined;
        readonly mediaType?: string | undefined;
      }[]
    | undefined;
  /** 随消息附带的文件附件（同上：只记名称/MIME/URL）。 */
  readonly files?:
    | readonly {
        readonly name?: string;
        readonly mediaType?: string;
        readonly url?: string;
      }[]
    | undefined;
}
