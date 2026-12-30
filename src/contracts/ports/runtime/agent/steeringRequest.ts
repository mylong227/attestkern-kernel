import type { FileAttachment, ImageContent } from '../../model/model.ts';

/** 宿主对当前回合的一次追加输入。重传时必须保留原消息 ID。 */
export interface SteeringRequest {
  readonly turnId: string;
  readonly messageId: string;
  readonly text: string;
  readonly images?: readonly ImageContent[];
  readonly files?: readonly FileAttachment[];
}
