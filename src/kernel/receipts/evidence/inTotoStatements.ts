import type { InTotoDigest } from '../../../contracts/ports/receipts/inTotoDigest.ts';
import type { InTotoStatement } from '../../../contracts/ports/receipts/inTotoStatement.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/** in-toto Statement v1 的唯一形状守卫与 DSSE payloadType 常量。 */
export class InTotoStatements {
  /** DSSE 中 in-toto Statement 的媒体类型。 */
  public static readonly PAYLOAD_TYPE = 'application/vnd.in-toto+json';
  private static readonly HASH_SHAPE = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly DIGEST_VALUES = Shape.recordOf(InTotoStatements.HASH_SHAPE);
  private static readonly DIGEST_REQUIRED = Shape.objectOf({ sha256: InTotoStatements.HASH_SHAPE });
  private static readonly SUBJECT_SHAPE = Shape.objectOf({
    name: Shape.matching(/\S/u),
    digest: (value: unknown): value is InTotoDigest => InTotoStatements.isDigest(value),
  });
  private static readonly STATEMENT_SHAPE = Shape.objectOf({
    _type: Shape.literal('https://in-toto.io/Statement/v1'),
    subject: Shape.nonEmptyArrayOf(InTotoStatements.SUBJECT_SHAPE),
    predicateType: Shape.matching(/\S/u),
    predicate: Shape.isObject,
  });

  private constructor() {}

  /**
   * 校验 in-toto Statement v1；subject 非空、sha256 必填且所有摘要为 64 位小写 hex。
   * @param value 外部 JSON。
   * @returns 合法 Statement 时为 true。
   */
  public static isStatement(value: unknown): value is InTotoStatement {
    return InTotoStatements.STATEMENT_SHAPE(value);
  }

  private static isDigest(value: unknown): value is InTotoDigest {
    return InTotoStatements.DIGEST_VALUES(value) && InTotoStatements.DIGEST_REQUIRED(value);
  }
}
