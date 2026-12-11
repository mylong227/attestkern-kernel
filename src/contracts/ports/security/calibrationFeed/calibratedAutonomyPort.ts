import type { CalibrationFeed } from "../calibrationFeed.ts";
import type { ConformalEvidenceSource } from '../conformalEvidence/conformalEvidenceSource.ts';

/**
 * 校准自主性组合端口（M45 观测 + M47 证据）：组合根只暴露一个对象，
 * 执行层按需消费；未启用时整体 undefined，两个能力同时缺席。
 */
export interface CalibratedAutonomyPort extends CalibrationFeed, ConformalEvidenceSource {}
