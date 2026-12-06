import type { StringReplaceFailure } from "./stringReplaceFailure.ts";
import type { StringReplaceSuccess } from "./stringReplaceSuccess.ts";

export type { StringReplaceFailure } from "./stringReplaceFailure.ts";
export type { StringReplaceSuccess } from "./stringReplaceSuccess.ts";

/** 替换结果（成功 / 失败判别联合）。 */
export type StringReplaceOutcome = StringReplaceSuccess | StringReplaceFailure;
