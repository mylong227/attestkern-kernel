import type { WorkspaceSafeFsErrorCode } from './workspaceSafeFsErrorCode.ts';

/** 安全探测结果。 */
export type WorkspaceSafeStatResult =
  | {
      readonly ok: true;
      readonly size: number;
      readonly isFile: boolean;
      readonly mtimeMs: number;
    }
  | { readonly ok: false; readonly code: WorkspaceSafeFsErrorCode; readonly message: string };
