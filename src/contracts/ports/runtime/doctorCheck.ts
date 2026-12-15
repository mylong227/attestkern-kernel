/** DoctorReport 中的单项诊断结果。 */
export interface DoctorCheck {
  readonly id: string;
  readonly severity: 'ok' | 'warning' | 'error';
  readonly detail: string;
  readonly actionable: string;
}
