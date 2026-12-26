import type { DoctorCheck } from './doctorCheck.ts';

/** 内核自诊断报告：宿主 CLI 只负责展示，判定与依据全部来自内核。 */
export interface DoctorReport {
  readonly version: 1;
  readonly generatedAt: string;
  readonly checks: readonly DoctorCheck[];
  /** 人可读摘要（与 checks 同源，不单独维护文案真相）。 */
  readonly summary: string;
}
