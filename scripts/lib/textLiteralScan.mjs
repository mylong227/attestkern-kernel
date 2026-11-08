/**
 * 硬编码文案残留扫描（反硬编码门禁的单一实现）。
 *
 * 口径：`src/**\/*.ts` 中**含中文的字符串/模板字面量**，排除：
 *  - 机器契约位置（属性名 / import 说明符 / case 标签 / 类型节点 / enum 成员 /
 *    `as const` / `satisfies`）；
 *  - Playwright/CDP 会把回调函数源码序列化到浏览器执行的位置（`page.evaluate` 等），
 *    那里的字面量不能换成依赖 `node:fs` 的目录查找；
 *  - 配置加载器自身的自举报错（配置不可用时仍要能说人话，不能反过来依赖配置）；
 *  - 浏览器 bundle 里的 `projectSession`（`view:check` 要求零 node 依赖）。
 *
 * 用法：测试 `tests/unit/kernelTexts.test.ts` 调用 `TextLiteralScan.scan(root)`，
 * 断言返回空数组；新增文案应落 `defaults/kernel-texts.json` 或对应分域目录。
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { SourceGraph } from './sourceGraph.mjs';

/** 自举文案：配置加载/校验失败时的报错必须留在代码里。 */
export const BOOTSTRAP_FILES = new Set([
  'src/kernel/util/builtinDefaults.ts',
  'src/kernel/util/textCatalog.ts',
  'src/kernel/util/kernelTexts.ts',
  'src/kernel/util/harnessTexts.ts',
  'src/kernel/util/toolTexts.ts',
  'src/kernel/util/reportTexts.ts',
  'src/kernel/util/toolResultTexts.ts',
  'src/kernel/core/toolExposureLexicon.ts',
]);

/** 浏览器 bundle：`workbench-view` 的运行时图必须零 node 依赖。 */
export const BROWSER_BUNDLE_FILES = new Set(['src/kernel/workbench/projectSession.ts']);

/** 扫描器（纯静态）。 */
export class TextLiteralScan {
  constructor() {
    throw new Error('TextLiteralScan 是纯静态类');
  }

  /** 是否是值得外置的「文案」：汉字/中文标点，且不是单字符逻辑记号。 */
  static isText(text) {
    const ideographs = (text.match(/[\u4e00-\u9fff]/gu) ?? []).length;
    if (ideographs >= 2) return true;
    if (ideographs === 1) return text.length >= 3;
    const punctuation = (text.match(/[\u3000-\u303f\uff00-\uffef]/gu) ?? []).length;
    return punctuation >= 1 && text.length >= 4;
  }

  /** 是否位于机器契约 / 函数序列化位置。 */
  static isContractPosition(node) {
    const parent = node.parent;
    if (parent === undefined) return false;
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
    if (ts.isImportTypeNode(parent)) return true;
    if (ts.isCallExpression(parent)) {
      const callee = parent.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
      if (callee.getText().trim() === 'require') return true;
    }
    if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
    if (ts.isPropertySignature(parent) && parent.name === node) return true;
    if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
    if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
    if (ts.isQualifiedName(parent) && parent.right === node) return true;
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return true;
    if (ts.isCaseClause(parent) || ts.isDefaultClause(parent)) return true;
    if (ts.isTaggedTemplateExpression(parent)) return true;
    if (ts.isEnumMember(parent)) return true;
    let current = node.parent;
    while (current !== undefined) {
      if (
        (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
        current.parent !== undefined &&
        ts.isCallExpression(current.parent) &&
        current.parent.arguments.includes(current)
      ) {
        const callee = current.parent.expression.getText().split('.').at(-1) ?? '';
        if (
          ['evaluate', 'evaluateHandle', 'evaluateAll', 'addInitScript', 'waitForFunction'].includes(
            callee,
          )
        ) {
          return true;
        }
      }
      if (ts.isTypeNode(current)) return true;
      if (ts.isEnumMember(current)) return true;
      if (ts.isAsExpression(current) && current.type.kind === ts.SyntaxKind.ConstKeyword) {
        return true;
      }
      if (ts.isSatisfiesExpression(current)) return true;
      if (ts.isSourceFile(current)) break;
      current = current.parent;
    }
    return false;
  }

  /**
   * 扫描一个文件。
   *
   * @param {string} file 绝对路径。
   * @param {string} root 项目根。
   * @returns {{file: string, line: number, text: string}[]} 残留列表。
   */
  static scanFile(file, root) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const rows = [];
    const visit = (node) => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node)
      ) {
        const text = ts.isTemplateExpression(node)
          ? node.getText(source)
          : node.text;
        if (TextLiteralScan.isText(text) && !TextLiteralScan.isContractPosition(node)) {
          rows.push({
            file: relative(root, file).split('\\').join('/'),
            line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
            text,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return rows;
  }

  /**
   * 全仓扫描（跳过自举与浏览器 bundle 例外）。
   *
   * @param {string} root 项目根。
   * @returns {{rows: object[], scanned: number}} 结果。
   */
  static scan(root) {
    const files = SourceGraph.walkSources(join(root, 'src'));
    const rows = [];
    let scanned = 0;
    for (const file of files) {
      const rel = relative(root, file).split('\\').join('/');
      if (BOOTSTRAP_FILES.has(rel) || BROWSER_BUNDLE_FILES.has(rel)) continue;
      scanned += 1;
      rows.push(...TextLiteralScan.scanFile(file, root));
    }
    return { rows, scanned };
  }
}
