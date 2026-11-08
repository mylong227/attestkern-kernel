/**
 * 抽取结果（已归一化的三元组）。
 */
export interface TemporalTriple {
  /** 归一化主语。 */
  readonly subject: string;
  /** 归一化谓词。 */
  readonly predicate: string;
  /** 归一化宾语。 */
  readonly object: string;
}

/**
 * 抽取候选：某个算子在文本中的位置、长度、优先级与归一化谓词。
 *
 * 为什么需要「优先级」：同一段文本可能同时含冒号与系动词（`Note: the config is at path`），
 * 取**出现位置最靠前**的算子作为主分割；位置相同时按固定优先级裁决（箭头 > 动词 > 系动词 > 冒号）。
 */
interface TripleCandidate {
  /** 算子在文本中的起始下标。 */
  readonly operatorIndex: number;
  /** 算子长度（用于切出宾语）。 */
  readonly operatorLength: number;
  /** 同位置时的裁决优先级（越小越优先）。 */
  readonly priority: number;
  /** 归一化后的谓词。 */
  readonly predicate: string;
}

/** 单个算子的识别规则：模式、同位置裁决优先级与谓词归一。 */
interface OperatorRule {
  /** 算子模式（不得带 `g` 旗标，避免 `lastIndex` 跨次污染）。 */
  readonly pattern: RegExp;
  /** 同位置裁决优先级（越小越优先）。 */
  readonly priority: number;
  /** 由算子原文得到归一化谓词。 */
  readonly predicateOf: (raw: string) => string;
}

/** 英文冠词（归一化时整词丢弃）。 */
const ARTICLES: ReadonlySet<string> = new Set(['the', 'a', 'an']);

/**
 * 事实文本 → 归一化三元组的确定性解析器。
 *
 * ## 抽取规则（确定性，无模型、无第三方依赖）
 *
 * 依次识别（同一文本取**最靠前**的算子；同位置按箭头 > 动词 > 系动词 > 冒号的优先级）：
 * 1. `X -> Y`（也认 `→`）⇒ 谓词 `->`；
 * 2. `X uses/requires/prefers/owns Y`（也认第三人称与动词原形）⇒ 谓词 `use/require/prefer/own`；
 * 3. `X is/are/was/were Y` ⇒ 谓词 `is`（时态统一归并为 `is`，使「同一主谓的时态改写」能正确结代）；
 * 4. `X: Y`（也认全角 `：`）⇒ 谓词 `is`。
 *
 * 主语/宾语归一化：小写、标点/符号替换为空白、去英文冠词（the/a/an）、折叠多余空白。
 * 归一化后任一侧为空、或两侧相同 ⇒ **不建边**（无法解析不产生边，不猜）。
 */
export class TemporalTripleParser {
  /** 算子识别规则表（顺序无关；命中后按文本位置与优先级裁决）。 */
  private readonly rules: readonly OperatorRule[];

  /** 构造解析器：算子规则表在实例上不可变。 */
  public constructor() {
    this.rules = [
      { pattern: /->|→/u, priority: 0, predicateOf: () => '->' },
      {
        pattern: /\b(uses?|requires?|prefers?|owns?)\b/iu,
        priority: 1,
        predicateOf: (raw) => this.canonicalVerb(raw),
      },
      { pattern: /\b(is|are|was|were)\b/iu, priority: 2, predicateOf: () => 'is' },
      { pattern: /[:：]/u, priority: 3, predicateOf: () => 'is' },
    ];
  }

  /**
   * 从事实文本抽取三元组（规则见类注释；无法解析返回 undefined）。
   * @param text 事实文本。
   * @returns 归一化三元组；无法解析时为 undefined。
   */
  public extract(text: string): TemporalTriple | undefined {
    const candidates = this.rules.flatMap((rule) => this.candidatesOf(text, rule));
    candidates.sort(
      (left, right) => left.operatorIndex - right.operatorIndex || left.priority - right.priority,
    );
    for (const candidate of candidates) {
      const subject = this.normalizeEntity(text.slice(0, candidate.operatorIndex));
      const object = this.normalizeEntity(
        text.slice(candidate.operatorIndex + candidate.operatorLength),
      );
      if (subject === '' || object === '' || subject === object) {
        continue;
      }
      return { subject, predicate: candidate.predicate, object };
    }
    return undefined;
  }

  /**
   * 把某个算子的**首个**出现位置收进候选列表。
   * @param text 事实文本。
   * @param rule 算子识别规则（模式不得带 `g` 旗标）。
   * @returns 候选列表：命中一个算子返回单元素列表，未命中返回空列表。
   */
  private candidatesOf(text: string, rule: OperatorRule): readonly TripleCandidate[] {
    const match = rule.pattern.exec(text);
    if (match === null) {
      return [];
    }
    const raw = match[0];
    return [
      {
        operatorIndex: match.index,
        operatorLength: raw.length,
        priority: rule.priority,
        predicate: rule.predicateOf(raw),
      },
    ];
  }

  /**
   * 实体归一化：小写、标点/符号 → 空白、去冠词、折叠空白。
   * @param raw 原始实体片段。
   * @returns 归一化实体（可能为空串 ⇒ 调用方不建边）。
   */
  private normalizeEntity(raw: string): string {
    return raw
      .toLowerCase()
      .replace(/[\p{P}\p{S}]/gu, ' ')
      .split(/\s+/u)
      .filter((word) => word !== '' && !ARTICLES.has(word))
      .join(' ');
  }

  /**
   * 谓词动词归一（`uses/use` → `use`，其余同理）。
   * @param raw 匹配到的动词原文。
   * @returns 归一化谓词（模板只匹配四个动词族，兜底为 `own`）。
   */
  private canonicalVerb(raw: string): string {
    const lower = raw.toLowerCase();
    if (lower.startsWith('use')) {
      return 'use';
    }
    if (lower.startsWith('require')) {
      return 'require';
    }
    if (lower.startsWith('prefer')) {
      return 'prefer';
    }
    return 'own';
  }
}
