import { relative, sep } from 'node:path';
import ts from 'typescript-legacy';
import { AttestError, ErrorCode } from '../src/contracts/errors/attestError.ts';

/** 导出名指向声明，多个接口引用同一类型时只保存一份。 */
export interface EntrySignatures {
  readonly exports: Readonly<Record<string, string>>;
  readonly declarations: Readonly<Record<string, readonly string[]>>;
}

/** 读取编译器生成的声明树，只追踪从稳定入口可达的本地类型。 */
export class PublicSignatures {
  private readonly program: ts.Program;
  private readonly root: string;
  private readonly checker: ts.TypeChecker;
  private readonly printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  private readonly emitted = new Set<ts.SourceFile>();
  private readonly nodes = new Map<ts.Node, ts.Node>();
  private readonly pending = new Set<ts.Symbol>();

  public constructor(program: ts.Program, root: string) {
    this.program = program;
    this.root = root;
    this.checker = program.getTypeChecker();
  }

  public collect(symbols: readonly ts.Symbol[]): EntrySignatures {
    this.pending.clear();
    const names = new Map<string, string>();
    const declarations = new Map<string, string[]>();
    const declarationOrdinals = new Map<string, number>();
    for (const symbol of symbols) {
      const target = this.resolve(symbol);
      const typeOnly = !(target.flags & ts.SymbolFlags.Value) || symbol.declarations?.some((node) =>
        ts.isExportSpecifier(node) && (node.isTypeOnly || node.parent.parent.isTypeOnly));
      names.set(symbol.name, `${typeOnly ? 'type' : 'value'} ${target.name}`);
      this.pending.add(target);
    }
    // 迭代期间新发现的引用加入同一集合，递归类型和共享类型只访问一次。
    for (const symbol of this.pending) {
      const lines = this.describe(symbol);
      if (lines.length === 0) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `无法提取公开声明 ${symbol.name}`);
      }
      // 不同入口可能同时引用同名声明（如 embed 的导出类与其基类都叫 WorkflowRunner，
      // /receipts 的 EvidenceVerdict 与 RFC3161 撤销检查的局部类型同名）。首个声明保留
      // 原名，后续同名声明按发现顺序使用 `#2`、`#3`，确保两份签名都被快照且键稳定。
      const ordinal = (declarationOrdinals.get(symbol.name) ?? 0) + 1;
      declarationOrdinals.set(symbol.name, ordinal);
      const key = ordinal === 1 ? symbol.name : `${symbol.name}#${String(ordinal)}`;
      if (declarations.has(key)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `公开引用声明键冲突 ${key}`);
      }
      declarations.set(key, lines);
    }
    return {
      exports: Object.fromEntries([...names].sort(([a], [b]) => a.localeCompare(b, 'en'))),
      declarations: Object.fromEntries([...declarations].sort(([a], [b]) => a.localeCompare(b, 'en'))),
    };
  }

  private resolve(symbol: ts.Symbol): ts.Symbol {
    return symbol.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(symbol) : symbol;
  }

  /** 内存中按需生成 .d.ts，不依赖 dist。重载只保留编译器实际导出的签名。 */
  private emit(file: ts.SourceFile): void {
    if (this.emitted.has(file)) return;
    const result = this.program.emit(file, () => undefined, undefined, true, {
      afterDeclarations: [() => (output) => {
        if (ts.isSourceFile(output)) {
          for (const statement of output.statements) this.record(statement);
        }
        return output;
      }],
    });
    if (result.emitSkipped || result.diagnostics.length > 0) {
      const cause = result.diagnostics[0]?.messageText ?? '声明生成失败';
      throw new AttestError(ErrorCode.CONFIG_ERROR, ts.flattenDiagnosticMessageText(cause, '\n'));
    }
    this.emitted.add(file);
  }

  private record(statement: ts.Statement): void {
    if (ts.isVariableStatement(statement)) {
      for (const variable of statement.declarationList.declarations) {
        const list = ts.factory.updateVariableDeclarationList(statement.declarationList, [variable]);
        this.nodes.set(ts.getOriginalNode(variable), ts.factory.updateVariableStatement(statement, statement.modifiers, list));
      }
      return;
    }
    this.nodes.set(ts.getOriginalNode(statement), statement);
  }

  private describe(symbol: ts.Symbol): string[] {
    const lines: string[] = [];
    for (const declaration of symbol.declarations ?? []) {
      const file = declaration.getSourceFile();
      this.emit(file);
      const emitted = this.nodes.get(declaration);
      if (emitted === undefined) continue;
      const node = ts.isClassDeclaration(emitted) ? this.publicClass(emitted) : emitted;
      this.references(node, file);
      const text = this.printer.printNode(ts.EmitHint.Unspecified, node, file);
      lines.push(...text.split('\n'));
    }
    return lines;
  }

  private publicClass(node: ts.ClassDeclaration): ts.ClassDeclaration {
    const members = node.members.filter((member) => {
      if (member.name && ts.isPrivateIdentifier(member.name)) return false;
      return ts.isConstructorDeclaration(member) || !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private);
    });
    return ts.factory.updateClassDeclaration(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, members);
  }

  /** 只遍历发布声明，避免把方法体、导入表和私有字段引入兼容性承诺。 */
  private references(node: ts.Node, source: ts.SourceFile): void {
    let name = ts.isTypeReferenceNode(node) ? node.typeName
      : ts.isTypeQueryNode(node) ? node.exprName
      : ts.isImportTypeNode(node) ? node.qualifier
      : ts.isExpressionWithTypeArguments(node) ? node.expression : undefined;
    // typeof Factory.create 的声明归属于 Factory，方法本身不是顶层声明。
    if (ts.isTypeQueryNode(node) && name && ts.isQualifiedName(name)) name = name.left;
    if (name) {
      const original = ts.getOriginalNode(name);
      // 推断返回值时，声明生成器可能创建没有源位置的类型名。
      const symbol = this.checker.getSymbolAtLocation(original) ??
        (ts.isIdentifier(name) ? this.checker.resolveName(name.text, source,
          ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias, true) : undefined);
      if (symbol) {
        const target = this.resolve(symbol);
        const file = target.declarations?.[0]?.getSourceFile();
        if (file && !(target.flags & ts.SymbolFlags.TypeParameter) &&
            relative(this.root, file.fileName).startsWith(`src${sep}`)) {
          this.pending.add(target);
        }
      }
    }
    ts.forEachChild(node, (child) => this.references(child, source));
  }
}
