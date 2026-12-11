import type { ErrorCode } from '../attestError.ts';

/** 错误码取值类型。 */
export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];
