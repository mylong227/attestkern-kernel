import type { ChainFields } from '../../contracts/ports/runtime/runtimeTelemetry/chainFields.ts';
import { DigestEquals } from '../../foundation/digestEquals.ts';
import { HashChain } from './hashChain.ts';

/** 已通过字段守卫的哈希链顺序、前驱与摘要复核器。 */
export class HashChainSequenceVerifier {
  private constructor() {}

  /**
   * 校验一组完整链字段。
   * @param entries 与链字段一一对应的原始记录。
   * @param chains 字段守卫产出的完整链字段。
   * @param options 首条位置、规范化正文、分隔符与 HMAC 密钥。
   * @returns 通过或首个断裂位置。
   */
  public static verify<T>(
    entries: readonly T[],
    chains: readonly ChainFields[],
    options: {
      readonly firstSeq: number;
      readonly firstPrev: string;
      readonly canonicalOf: (entry: T, seq: number) => string;
      readonly sep: string;
      readonly hmacKey?: string | undefined;
    },
  ): { readonly ok: true } | { readonly ok: false; readonly brokenAt: number; readonly reason: string } {
    if (entries.length !== chains.length) {
      return { ok: false, brokenAt: options.firstSeq, reason: '链字段数量与记录数量不一致' };
    }
    let previous = options.firstPrev;
    for (let index = 0; index < chains.length; index += 1) {
      const fields = chains[index]!;
      const entry = entries[index]!;
      const position = options.firstSeq + index;
      if (fields.seq !== position) {
        return {
          ok: false,
          brokenAt: fields.seq,
          reason: `第 ${String(position)} 条 seq 与位置不符`,
        };
      }
      if (!DigestEquals.same(fields.prev, previous)) {
        return {
          ok: false,
          brokenAt: fields.seq,
          reason: `第 ${String(fields.seq)} 条 prev 与前一条 hash 不匹配`,
        };
      }
      const expected = HashChain.hash(
        previous,
        options.canonicalOf(entry, fields.seq),
        options.sep,
        options.hmacKey,
      );
      if (!DigestEquals.same(fields.hash, expected)) {
        return {
          ok: false,
          brokenAt: fields.seq,
          reason: `第 ${String(fields.seq)} 条 hash 不匹配，内容被篡改`,
        };
      }
      previous = fields.hash;
    }
    return { ok: true };
  }
}
