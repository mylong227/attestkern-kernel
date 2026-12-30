import type { FileAttachment, ImageContent } from "../../../../contracts/ports/model/model.ts";
import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 一条待注入的插话（与 `turns.run` 的 prompt/images/files 同构）。 */
export interface SteeringItem {
  /** 仅显式收据入口携带，旧 enqueue 保持原形。 */
  readonly receipt?: {
    readonly messageId: string; readonly turnId: string;
    readonly recorded: (event?: SessionEvent) => void;
  };
  /** 追加指令文本（允许空串：纯附件补充）。 */
  readonly text: string;
  /** 图片/视频等图像内容（可选，随 user 消息送入模型）。 */
  readonly images?: readonly ImageContent[] | undefined;
  /** 任意文件附件（可选，随 user 消息送入模型）。 */
  readonly files?: readonly FileAttachment[] | undefined;
}
