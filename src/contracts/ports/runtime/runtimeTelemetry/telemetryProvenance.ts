/** 数据来源：真实负载 / 已有诚实证据回填 / 离线仿真。 */
export const TELEMETRY_PROVENANCES = ['production', 'seed-bootstrap', 'synthetic-lab'] as const;

export type TelemetryProvenance = (typeof TELEMETRY_PROVENANCES)[number];
