import { basename } from 'node:path';
import ts from 'typescript-legacy';

/** Keeps each declaration in its own file while preserving legacy export facades. */
export class SourceTypeBoundary {
  private constructor() {}

  public static violations(file: string, text: string): string[] {
    // 后缀归一（2026-12-11 CR P1-4）：此前固定剥 `.ts`，`*.mjs` 会把后缀当成名字的一部分，
    // 使任何 `.mjs` 都恒判「文件名与类型不匹配」——扫描面一扩大就变成假红。
    const filename = basename(file).replace(/\.[cm]?[jt]s$/u, '');
    if (filename.includes('-')) return [file + ': filename must use camelCase (规则 9)'];
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const types = source.statements.filter((node) => ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node));
    if (types.length > 1) return [file + ': more than one top-level type (规则 9)'];
    const declaration = types[0];
    const name = declaration !== undefined && 'name' in declaration ? declaration.name?.getText(source) : undefined;
    if (declaration !== undefined && name?.toLowerCase() !== filename.toLowerCase()) {
      return [file + ': filename must match its top-level type (规则 9)'];
    }
    return [];
  }
}
