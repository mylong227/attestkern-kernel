import type { WorkspaceGuard } from '../../../util/workspaceGuard.ts';
import type { CaptureBudget } from "./captureBudget.ts";

/** 一次捕获的上下文（根、预算、真实路径守卫）。 */
export interface CaptureContext {
  readonly root: string;
  readonly budget: CaptureBudget;
  /** 工作区真实路径守卫（捕获侧同样要拒绝 junction/symlink 逃逸）。 */
  readonly guard: WorkspaceGuard;
}
