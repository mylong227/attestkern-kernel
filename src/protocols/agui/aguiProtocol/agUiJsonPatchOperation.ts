import type { AgUiJsonPatchAddOperation } from "./agUiJsonPatchAddOperation.ts";
import type { AgUiJsonPatchCopyOperation } from "./agUiJsonPatchCopyOperation.ts";
import type { AgUiJsonPatchMoveOperation } from "./agUiJsonPatchMoveOperation.ts";
import type { AgUiJsonPatchRemoveOperation } from "./agUiJsonPatchRemoveOperation.ts";
import type { AgUiJsonPatchReplaceOperation } from "./agUiJsonPatchReplaceOperation.ts";
import type { AgUiJsonPatchTestOperation } from "./agUiJsonPatchTestOperation.ts";

/**
 * RFC 6902 JSON Patch 操作联合。
 *
 * 映射器只生成 `add` / `replace` / `remove`（状态以对象键为粒度做增量；
 * 数组整体替换），其余三种保留完整类型面供调用方构造自定义补丁。
 */
export type AgUiJsonPatchOperation =
  | AgUiJsonPatchAddOperation
  | AgUiJsonPatchRemoveOperation
  | AgUiJsonPatchReplaceOperation
  | AgUiJsonPatchMoveOperation
  | AgUiJsonPatchCopyOperation
  | AgUiJsonPatchTestOperation;
