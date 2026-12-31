import type { FileAttachment, ImageContent } from '../../model/model.ts';

/** 单次执行的输入。信号只作用于取得会话槽位的这一轮。 */
export interface TaskInput {
  readonly prompt: string;
  readonly images?: readonly ImageContent[] | undefined;
  readonly files?: readonly FileAttachment[] | undefined;
  readonly signal?: AbortSignal | undefined;
}
