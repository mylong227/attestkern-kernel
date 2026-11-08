/** 观测种类。 */
export const TELEMETRY_KINDS = ['cycle', 'benchmark', 'selfcheck', 'backfill-seed'] as const;

export type TelemetryKind = (typeof TELEMETRY_KINDS)[number];
