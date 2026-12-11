import type { Ast } from "./ast.ts";
import type { Tok } from "./tok.ts";
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

/** 递归下降解析器：把策略表达式 token 序列解析为 AST（纯语法层，不涉及事实求值）。 */
export class Parser {
  /** 当前解析游标位置（已消费的 token 数）。 */
  private pos = 0;
  public constructor(
    /** 待解析的 token 序列（由 tokenize 产出）。 */
    private readonly toks: Tok[],
  ) {}

  /** 预览当前 token（不消费）。
   * @returns 游标处 token；已到末尾时为 undefined。
   */
  private peek(): Tok | undefined {
    return this.toks[this.pos];
  }
  /** 消费并返回当前 token。
   * @returns 游标处 token（游标前移一位）；已到末尾时为 undefined。
   */
  private next(): Tok | undefined {
    return this.toks[this.pos++];
  }

  /** 解析入口：token 序列 → 表达式 AST；空表达式解析为恒真字面量，存在多余 token 时抛错。
   * @returns 表达式 AST（or → and → not → 比较的优先级结构）。
   */
  public parse(): Ast {
    if (this.toks.length === 0) return { t: 'val', v: true }; // 空表达式 = 恒真
    const e = this.parseOr();
    if (this.pos !== this.toks.length) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `表达式存在多余 token`);
    return e;
  }

  /** 解析 or 层（最低优先级，左结合）。
   * @returns or 表达式 AST；无 or 时为下层 and 结果。
   */
  private parseOr(): Ast {
    let left = this.parseAnd();
    while (this.peek()?.k === 'or') {
      this.next();
      left = { t: 'or', l: left, r: this.parseAnd() };
    }
    return left;
  }

  /** 解析 and 层（左结合）。
   * @returns and 表达式 AST；无 and 时为下层 not 结果。
   */
  private parseAnd(): Ast {
    let left = this.parseNot();
    while (this.peek()?.k === 'and') {
      this.next();
      left = { t: 'and', l: left, r: this.parseNot() };
    }
    return left;
  }

  /** 解析 not 层（前缀一元，可叠套）。
   * @returns not 表达式 AST；无 not 时为下层比较结果。
   */
  private parseNot(): Ast {
    if (this.peek()?.k === 'not') {
      this.next();
      return { t: 'not', e: this.parseNot() };
    }
    return this.parseComparison();
  }

  /** 解析比较层（== / != / ~ / in，双侧操作数）。
   * @returns 比较表达式 AST；当前 token 不是比较运算符时为单个操作数节点。
   */
  private parseComparison(): Ast {
    const left = this.parseOperand();
    const tok = this.peek();
    if (tok?.k === 'op') {
      this.next();
      const right = this.parseOperand();
      return { t: 'cmp', op: tok.v, l: left, r: right };
    }
    return left;
  }

  /** 解析原子操作数：括号子表达式、字面量或标识符。
   * @returns 操作数 AST 节点；表达式意外结束或 token 非法时抛错。
   */
  private parseOperand(): Ast {
    const tok = this.peek();
    if (tok === undefined) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `表达式意外结束`);
    if (tok.k === 'lparen') {
      this.next();
      const e = this.parseOr();
      if (this.peek()?.k !== 'rparen') throw new AttestError(ErrorCode.INVALID_ARGUMENT, `缺少右括号`);
      this.next();
      return e;
    }
    if (tok.k === 'str' || tok.k === 'num' || tok.k === 'bool') {
      this.next();
      return { t: 'val', v: tok.v };
    }
    if (tok.k === 'ident') {
      this.next();
      return { t: 'ident', name: tok.v };
    }
    // 其余 token 种类（op / and / or / not / rparen）都是「操作数位置上的非法 token」；
    // 原实现先 if 判一组再无条件 throw，等价于这一条无条件报错（删掉重复且不可达的分支）。
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, `表达式语法错误`);
  }
  /**
   * 词法分析：把策略表达式源码切分为 token 序列。
   * @param src string
   * @returns Tok[]
   */
  public static tokenize(src: string): Tok[] {
    const toks: Tok[] = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
      // `src[i] ?? ''` 的类型兜底：i < n 时下标必命中。
      /* v8 ignore next 1 */
      const c = src[i] ?? '';
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        i++;
        continue;
      }
      if (c === '(') {
        toks.push({ k: 'lparen' });
        i++;
        continue;
      }
      if (c === ')') {
        toks.push({ k: 'rparen' });
        i++;
        continue;
      }
      if (c === '"' || c === "'") {
        const quote = c;
        let j = i + 1;
        let s = '';
        while (j < n && src[j] !== quote) {
          s += src[j];
          j++;
        }
        if (j >= n) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `字符串未闭合`);
        toks.push({ k: 'str', v: s });
        i = j + 1;
        continue;
      }
      if (c === '=' && src[i + 1] === '=') {
        toks.push({ k: 'op', v: '==' });
        i += 2;
        continue;
      }
      if (c === '!' && src[i + 1] === '=') {
        toks.push({ k: 'op', v: '!=' });
        i += 2;
        continue;
      }
      if (c === '~') {
        toks.push({ k: 'op', v: '~' });
        i++;
        continue;
      }
      if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(src[i + 1] ?? ''))) {
        let j = i + 1;
        // j < n 时下标必命中；`?? ''` 仅为类型收口。
        /* v8 ignore next 1 */
        while (j < n && /[0-9.]/.test(src[j] ?? '')) j++;
        const num = Number(src.slice(i, j));
        if (Number.isNaN(num)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `非法数字: ${String(src.slice(i, j))}`);
        toks.push({ k: 'num', v: num });
        i = j;
        continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        let j = i + 1;
        // j < n 时下标必命中；`?? ''` 仅为类型收口。
        /* v8 ignore next 1 */
        while (j < n && /[A-Za-z0-9_]/.test(src[j] ?? '')) j++;
        const word = src.slice(i, j);
        if (word === 'and') toks.push({ k: 'and' });
        else if (word === 'or') toks.push({ k: 'or' });
        else if (word === 'not') toks.push({ k: 'not' });
        else if (word === 'in') toks.push({ k: 'op', v: 'in' });
        else if (word === 'true') toks.push({ k: 'bool', v: true });
        else if (word === 'false') toks.push({ k: 'bool', v: false });
        else toks.push({ k: 'ident', v: word });
        i = j;
        continue;
      }
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `无法识别的字符: ${String(c)}`);
    }
    return toks;
  }
}
