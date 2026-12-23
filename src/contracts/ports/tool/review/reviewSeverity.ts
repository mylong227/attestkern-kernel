export const REVIEW_SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const;

export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];
