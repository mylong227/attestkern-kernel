import type { ModelMessage } from "../../../../contracts/ports/model/model.ts";

/** 请求侧消息的附件字段子集（避免把整个 ModelMessage 依赖带进转换器）。 */
export type MessageWithAttachments = Pick<ModelMessage, 'images' | 'files'>;
