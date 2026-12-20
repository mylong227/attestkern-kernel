import { decodeProtectedHeader, flattenedVerify, importSPKI } from 'jose';
import type { A2aAgentCard } from '../../contracts/ports/a2aAgentCard.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { Jcs } from '../../foundation/jcs.ts';
import { Shape } from '../../foundation/shape/shape.ts';

/** 以宿主信任公钥复核 A2A 1.0 AgentCard 的至少一条签名。 */
export class A2aCardVerifier {
  private static readonly strings = Shape.arrayOf(Shape.isString);
  private static readonly shape = Shape.objectOf({
    name: Shape.isString, description: Shape.isString, version: Shape.isString,
    supportedInterfaces: Shape.arrayOf(Shape.objectOf({
      url: Shape.isString, protocolBinding: Shape.isString, protocolVersion: Shape.literal('1.0'),
      tenant: Shape.optional(Shape.isString),
    })),
    capabilities: Shape.objectOf({
      streaming: Shape.optional(Shape.isBoolean), pushNotifications: Shape.optional(Shape.isBoolean),
      extendedAgentCard: Shape.optional(Shape.isBoolean),
      extensions: Shape.optional(Shape.arrayOf(Shape.objectOf({ uri: Shape.isString }))),
    }),
    defaultInputModes: A2aCardVerifier.strings, defaultOutputModes: A2aCardVerifier.strings,
    skills: Shape.arrayOf(Shape.objectOf({
      id: Shape.isString, name: Shape.isString, description: Shape.isString, tags: A2aCardVerifier.strings,
    })),
    signatures: Shape.optional(Shape.arrayOf(Shape.objectOf({
      protected: Shape.isString, signature: Shape.isString, header: Shape.optional(Shape.isObject),
    }))),
  });
  private static readonly headerShape = Shape.objectOf({
    alg: Shape.literal('ES256', 'ES384', 'ES512', 'RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'EdDSA'),
    kid: Shape.matching(/\S/),
  });

  private constructor() {}

  /** @param value 标准 JSON 卡片。@param spkiPem 宿主信任公钥。@returns 验签后的卡片快照。 */
  public static async verify(value: unknown, spkiPem: string): Promise<A2aAgentCard> {
    const card = A2aCardVerifier.snapshot(value);
    const payload = Buffer.from(A2aCardVerifier.payloadOf(card)).toString('base64url');
    for (const signature of card.signatures ?? []) {
      try {
        const header = decodeProtectedHeader(signature);
        if (!A2aCardVerifier.headerShape(header)) continue;
        const key = await importSPKI(spkiPem, header.alg);
        await flattenedVerify({ protected: signature.protected, signature: signature.signature, payload, ...(signature.header === undefined ? {} : { header: signature.header }) }, key, { algorithms: [header.alg] });
        return card;
      } catch {
        // 单个签名不匹配，不妨碍同一卡片的另一条可信签名。
      }
    }
    throw new AttestError(ErrorCode.VERIFICATION_FAILED, 'A2A 卡没有匹配信任公钥的有效签名');
  }

  private static snapshot(value: unknown): A2aAgentCard {
    try {
      const copy: unknown = JSON.parse(Jcs.serialize(value));
      if (A2aCardVerifier.shape(copy) && copy.supportedInterfaces.length > 0) return copy;
    } catch {
      // 非 JSON 值、环及非法形状统一按边界输入错误处理。
    }
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'A2A 卡必须符合 1.0 AgentCard 形状');
  }

  /** JCS 前排除签名和未设值的重复字段；显式 optional false 保留。 */
  private static payloadOf(card: A2aAgentCard): string {
    const payload = A2aCardVerifier.withoutEmptyLists(card, ['securityRequirements']);
    delete payload['signatures'];
    payload['capabilities'] = A2aCardVerifier.withoutEmptyLists(card.capabilities, ['extensions']);
    payload['skills'] = card.skills.map((skill) => A2aCardVerifier.withoutEmptyLists(skill, ['examples', 'inputModes', 'outputModes', 'securityRequirements']));
    return Jcs.serialize(payload);
  }

  private static withoutEmptyLists(value: Readonly<Record<string, unknown>>, fields: readonly string[]): Record<string, unknown> {
    const result = { ...value };
    for (const field of fields) {
      const entry = result[field];
      if (Shape.isArray(entry) && entry.length === 0) delete result[field];
    }
    return result;
  }
}
