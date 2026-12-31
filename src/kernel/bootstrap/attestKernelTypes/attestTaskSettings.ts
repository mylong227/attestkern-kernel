import type { AttestTaskOptions } from './attestTaskOptions.ts';

/** 至少一个任务专用字段。只有旧字段的对象仍匹配完整实例。 */
export type AttestTaskSettings = AttestTaskOptions & { readonly model?: string } & {
  [Key in keyof AttestTaskOptions]-?: Key extends 'workspaceRoot' | 'maxSteps'
    ? never : Required<Pick<AttestTaskOptions, Key>>;
}[keyof AttestTaskOptions];
