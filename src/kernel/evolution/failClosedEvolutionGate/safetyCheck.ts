import type { Candidate } from "../../../contracts/ports/runtime/evolution.ts";

/** 安全检查：返回 false 即拒（fail-closed）。 */
export type SafetyCheck = (candidate: Candidate) => boolean | Promise<boolean>;
