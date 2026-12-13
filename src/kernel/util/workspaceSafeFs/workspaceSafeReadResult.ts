import type { WorkspaceSafeFsErrorCode } from './workspaceSafeFsErrorCode.ts';

/** 安全读取结果。 */
export type WorkspaceSafeReadResult =
  | {
      readonly ok: true;
      readonly target: string;
      readonly buffer: Buffer;
      readonly size: number;
    }
  | { readonly ok: false; readonly code: WorkspaceSafeFsErrorCode; readonly message: string };
