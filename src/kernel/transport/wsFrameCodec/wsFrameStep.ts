import type { WsParsedFrame } from "./wsParsedFrame.ts";

/** 解析一步的结论（判别式：不用「默认值 / 异常」表达三种状态）。 */
export type WsFrameStep =
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'frame'; readonly frame: WsParsedFrame; readonly consumed: number }
  | {
      readonly kind: 'error';
      /** 关闭状态码（RFC6455 §7.4.1）。 */
      readonly code: number;
      /** 可读原因。 */
      readonly reason: string;
    };
