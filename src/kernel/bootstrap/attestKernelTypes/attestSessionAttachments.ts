import type { FileAttachment, ImageContent } from '../../../contracts/ports/model/model.ts';

/** 分叉或补充要求的附件。 */
export interface AttestSessionAttachments {
  readonly images?: readonly ImageContent[] | undefined;
  readonly files?: readonly FileAttachment[] | undefined;
}
