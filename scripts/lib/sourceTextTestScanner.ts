import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { SourceGraph } from './sourceGraph.ts';

/** Finds implementation reads, including aliased readers and local path variables. */
export class SourceTextTestScanner {
  private constructor() {}

  public static count(root: string): number {
    return SourceGraph.walkSources(resolve(root, 'tests'), {
      extensions: ['.test.ts'], skipDeclarationFiles: true,
    }).filter((file) => SourceTextTestScanner.readsImplementation(root, file)).length;
  }

  private static readsImplementation(root: string, file: string): boolean {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const readers = new Set(['readFile', 'readFileSync', 'readText']);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
          !/^(node:)?fs(\/promises)?$/.test(statement.moduleSpecifier.text)) continue;
      const names = statement.importClause?.namedBindings;
      if (names === undefined || !ts.isNamedImports(names)) continue;
      for (const specifier of names.elements) {
        if (readers.has(specifier.propertyName?.text ?? specifier.name.text)) readers.add(specifier.name.text);
      }
    }
    let found = false;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const name = ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text : node.expression.getText(source);
        if (readers.has(name) && node.arguments[0] !== undefined) {
          found ||= SourceTextTestScanner.pointsToImplementation(root, file, node.arguments[0], new Set());
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  }

  private static pointsToImplementation(root: string, file: string, node: ts.Node, seen: Set<ts.Node>): boolean {
    if (seen.has(node)) return false;
    seen.add(node);
    if (ts.isStringLiteralLike(node) && /(?:^|\/)(src|scripts)\//.test(node.text)) {
      return existsSync(resolve(dirname(file), node.text)) || existsSync(resolve(root, node.text));
    }
    if (ts.isIdentifier(node)) {
      const initializer = SourceTextTestScanner.initializer(node);
      return initializer !== undefined && SourceTextTestScanner.pointsToImplementation(root, file, initializer, seen);
    }
    let found = false;
    ts.forEachChild(node, (child) => {
      found ||= SourceTextTestScanner.pointsToImplementation(root, file, child, seen);
    });
    return found;
  }

  private static initializer(identifier: ts.Identifier): ts.Expression | undefined {
    for (let scope: ts.Node | undefined = identifier.parent; scope !== undefined; scope = scope.parent) {
      if (ts.isFunctionLike(scope) && scope.parameters.some((parameter) =>
        ts.isIdentifier(parameter.name) && parameter.name.text === identifier.text)) return undefined;
      if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        const declaration = statement.declarationList.declarations.find((entry) =>
          ts.isIdentifier(entry.name) && entry.name.text === identifier.text);
        if (declaration !== undefined) return declaration.initializer;
      }
    }
    return undefined;
  }
}
