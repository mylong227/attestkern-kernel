import { basename } from 'node:path';
import ts from 'typescript';

/** Keeps each declaration in its own file while preserving legacy export facades. */
export class SourceTypeBoundary {
  private constructor() {}

  public static violations(file: string, text: string): string[] {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const types = source.statements.filter((node) => ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node));
    if (types.length > 1) return [file + ': more than one top-level type (规则 9)'];
    const declaration = types[0];
    if (declaration !== undefined && 'name' in declaration &&
        declaration.name?.getText(source).toLowerCase() !== basename(file, '.ts').toLowerCase()) {
      return [file + ': filename must match its top-level type (规则 9)'];
    }
    return [];
  }
}
