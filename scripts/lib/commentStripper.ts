/**
 * 注释剥离器（门禁脚本共用的单一实现）。
 *
 * 为什么需要（2026-11-11 复核）：旧 `StyleCheck.stripComments` 用两条正则剥注释，
 * 只认「行首 `//`」，且完全不知道字符串/模板/正则字面量的存在。后果有两类：
 *
 *  1. **假阴性/假阳性**：`const a = 1; // function fake() {}` 这种行尾注释被当成代码；
 *     `'export function inString() {}'` 这种字符串字面量也被当成代码——`function` 门禁
 *     因此无法扩展到 `tests/`（测试里有大量 `function` 夹具字符串），而宪法要求「全仓」。
 *  2. **第二份实现**：十来个文案扫描用例各自 `import` 这个函数来剥注释，口径不一致
 *     就会让「文案是否硬编码」的判据漂移。
 *
 * 本类用单遍状态机剥掉 `//` 与 `/* *\/`（保留换行与字符位置，行号不漂移），
 * 字符串/模板/正则字面量的内容原样保留——它们不是注释。
 *
 * 用法：`StyleCheck.stripComments` 与文案扫描用例都走 `CommentStripper.strip`。
 */
export class CommentStripper {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('CommentStripper 是纯静态类，禁止实例化');
  }

  /**
   * 剥掉注释，保留全部其它字符与换行位置。
   *
   * @param text 源码文本。
   * @returns 等长文本：注释字符变成空格，换行原样保留。
   */
  static strip(text: string): string {
    const output = text.split('');
    const blank = (index: number): void => {
      if (index < output.length && output[index] !== '\n' && output[index] !== '\r') {
        output[index] = ' ';
      }
    };
    let index = 0;
    /** 当前词法状态：代码 / 行注释 / 块注释 / 字符串 / 模板 / 正则。 */
    let mode = 'code';
    /** 花括号深度：用于识别模板 `${...}` 的结束位置。 */
    let braceDepth = 0;
    /** 模板插值入口处保存的花括号深度（支持嵌套模板）。 */
    const interpolationDepths = [];
    /** 正则字符类 `[...]` 内不结束正则。 */
    let inCharacterClass = false;
    /** 上一个有效代码字符，用于区分除号与正则起始。 */
    let previousSignificant = '';
    /** 最近一个标识符（区分 `return /re/` 与 `a / b`）。 */
    let lastWord = '';
    let word = '';
    const regexKeywords = new Set([
      'return',
      'typeof',
      'instanceof',
      'case',
      'in',
      'of',
      'new',
      'delete',
      'void',
      'do',
      'else',
      'yield',
      'await',
    ]);
    const isWordChar = (character: string): boolean => /[A-Za-z0-9_$]/.test(character);
    const canStartRegex = () =>
      previousSignificant === '' ||
      '([{,;:=!&|?+-*%~^<>'.includes(previousSignificant) ||
      (isWordChar(previousSignificant) && regexKeywords.has(lastWord));

    while (index < text.length) {
      const character = text[index];
      const next = index + 1 < text.length ? text[index + 1] : '';
      if (mode === 'code') {
        if (character === '/' && next === '/') {
          blank(index);
          blank(index + 1);
          mode = 'line';
          index += 2;
          continue;
        }
        if (character === '/' && next === '*') {
          blank(index);
          blank(index + 1);
          mode = 'block';
          index += 2;
          continue;
        }
        if (character === "'") {
          mode = 'single';
          index += 1;
          continue;
        }
        if (character === '"') {
          mode = 'double';
          index += 1;
          continue;
        }
        if (character === '`') {
          mode = 'template';
          index += 1;
          continue;
        }
        if (character === '/' && canStartRegex()) {
          mode = 'regex';
          inCharacterClass = false;
          index += 1;
          continue;
        }
        if (character === '{') {
          braceDepth += 1;
        } else if (character === '}') {
          if (interpolationDepths.length > 0 && braceDepth === interpolationDepths.at(-1)) {
            interpolationDepths.pop();
            braceDepth -= 1;
            mode = 'template';
            index += 1;
            continue;
          }
          braceDepth -= 1;
        }
        if (isWordChar(character)) {
          word += character;
          lastWord = word;
        } else {
          word = '';
        }
        if (!/\s/.test(character)) previousSignificant = character;
        index += 1;
        continue;
      }
      if (mode === 'line') {
        if (character === '\n') {
          mode = 'code';
          previousSignificant = '';
          word = '';
          index += 1;
          continue;
        }
        blank(index);
        index += 1;
        continue;
      }
      if (mode === 'block') {
        if (character === '*' && next === '/') {
          blank(index);
          blank(index + 1);
          mode = 'code';
          index += 2;
          continue;
        }
        blank(index);
        index += 1;
        continue;
      }
      if (mode === 'single' || mode === 'double') {
        if (character === '\\') {
          index += 2;
          continue;
        }
        if ((mode === 'single' && character === "'") || (mode === 'double' && character === '"')) {
          mode = 'code';
          previousSignificant = character;
          index += 1;
          continue;
        }
        index += 1;
        continue;
      }
      if (mode === 'template') {
        if (character === '\\') {
          index += 2;
          continue;
        }
        if (character === '`') {
          mode = 'code';
          previousSignificant = character;
          index += 1;
          continue;
        }
        if (character === '$' && next === '{') {
          interpolationDepths.push(braceDepth + 1);
          braceDepth += 1;
          mode = 'code';
          previousSignificant = '';
          word = '';
          index += 2;
          continue;
        }
        index += 1;
        continue;
      }
      // mode === 'regex'
      if (inCharacterClass) {
        if (character === '\\') {
          index += 2;
          continue;
        }
        if (character === ']') inCharacterClass = false;
        index += 1;
        continue;
      }
      if (character === '\\') {
        index += 2;
        continue;
      }
      if (character === '[') {
        inCharacterClass = true;
        index += 1;
        continue;
      }
      if (character === '/') {
        mode = 'code';
        previousSignificant = '/';
        word = '';
        index += 1;
        continue;
      }
      if (character === '\n') {
        // 未闭合正则（例如被注释掉的半截代码）不吞到下一行：按除号语义退回代码状态。
        mode = 'code';
        previousSignificant = '';
        index += 1;
        continue;
      }
      index += 1;
    }
    return output.join('');
  }
}
