import type { FileAttachment } from "../../../../contracts/ports/model/fileAttachment.ts";

/** 事件 payload 里本适配器关心的切片。 */
export interface FilesPayload {
  readonly files?: readonly FileAttachment[];
  readonly [key: string]: unknown;
}
