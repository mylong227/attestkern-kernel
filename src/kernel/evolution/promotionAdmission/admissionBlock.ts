
/** 准入层判定（哪一级闸剔除 + 依据）。 */
export interface AdmissionBlock {
  readonly stage: 'diversity' | 'annealing';
  readonly detail: string;
}
