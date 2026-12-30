import { Shape } from './shape/shape.ts';

/** 交付报告与步骤历史共用的证据身份和完整性判据。这里只验证摘要，不执行命令。 */
export class CompletionEvidence {
  private constructor() {}

  public static readonly digest = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly testRun = Shape.objectOf({
    planId: Shape.optional(CompletionEvidence.digest),
    requiredChecks: Shape.optional(Shape.isNonNegativeInt),
    completedChecks: Shape.optional(Shape.isNonNegativeInt),
    attemptId: Shape.optional(Shape.matching(/^[a-zA-Z0-9_-]{1,128}$/u)),
    coverageId: Shape.optional(CompletionEvidence.digest),
    schemaVersion: Shape.literal(1), state: Shape.literal('passed'), reason: Shape.literal('confirmed-tests'),
    source: Shape.literal('turn-end', 'after-write'), scope: Shape.literal('workspace-command'),
    commandId: CompletionEvidence.digest, directory: Shape.literal('.'),
    before: CompletionEvidence.digest, revision: CompletionEvidence.digest,
    exitCode: Shape.literal(0), truncated: Shape.literal(false),
    counts: Shape.objectOf({
      runner: Shape.matching(/\S/u), total: Shape.isNonNegativeInt, passed: Shape.isNonNegativeInt,
      failed: Shape.literal(0),
    }),
  });
  private static readonly patch = Shape.objectOf({
    schemaVersion: Shape.literal(1), state: Shape.literal('completed', 'findings'),
    required: Shape.isBoolean, coverage: Shape.literal('complete'), reason: Shape.literal('reviewed-patch'),
    patchId: CompletionEvidence.digest, revision: CompletionEvidence.digest,
    findings: Shape.isNonNegativeInt, blocking: Shape.isNonNegativeInt,
    reviewer: Shape.optional(Shape.literal('shared-port', 'dedicated-port')),
    severities: Shape.optional(Shape.objectOf({
      blocker: Shape.isNonNegativeInt, major: Shape.isNonNegativeInt, minor: Shape.isNonNegativeInt, nit: Shape.isNonNegativeInt,
    })),
  });

  public static confirmed(value: unknown): boolean {
    if (!this.testRun(value)) return false;
    if (!value.planId || !value.attemptId || !value.coverageId ||
        value.completedChecks !== 1 || value.requiredChecks !== 1) return false;
    return value.before === value.revision
      && Number.isSafeInteger(value.counts.total) && value.counts.total > 0 && value.counts.total === value.counts.passed;
  }

  public static reviewed(value: unknown): boolean {
    if (!this.patch(value)) return false;
    const counts = value.severities;
    if (counts && (counts.blocker + counts.major !== value.blocking
      || value.blocking + counts.minor + counts.nit !== value.findings)) return false;
    return Number.isSafeInteger(value.findings) && value.blocking <= value.findings
      && (value.state === 'findings') === (value.findings > 0);
  }

  public static noChanges(value: unknown): boolean {
    return Shape.isObject(value) && value['schemaVersion'] === 1 && value['state'] === 'not-needed'
      && value['coverage'] === 'complete' && value['reason'] === 'no-tracked-changes'
      && typeof value['required'] === 'boolean' && value['patchId'] === undefined && value['revision'] === undefined
      && value['blocking'] === undefined && value['findings'] === undefined
      && value['reviewer'] === undefined && value['severities'] === undefined;
  }
}
