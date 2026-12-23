import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-legacy';
import { SourceGraph } from './sourceGraph.ts';

export interface SourceDependency {
  readonly from: string;
  readonly to: string;
  readonly kind: 'runtime' | 'type';
  /** 同一文件对目标的全部运行时引用都是动态 import。 */
  readonly deferred?: boolean;
}

/** 将实际语法节点解析为仓库相对路径。文件图与模块图只扫描一次，注释和字符串示例不产生边。 */
export class SourceDependencies {
  public readonly declared = new Map<string, ReadonlySet<string>>();
  public readonly publicEntries = new Set<string>();
  public readonly namedEntries = new Set<string>();
  private readonly root: string;
  private readonly files: ReadonlySet<string>;
  private readonly options: ts.CompilerOptions;
  private readonly packageTargets = new Map<string, string>();
  private readonly paths = new Map<string, string>();

  public constructor(root: string, files: ReadonlySet<string>) {
    this.root = root;
    this.files = files;
    for (const file of files) this.paths.set(ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase(), file);
    const config = join(root, 'tsconfig.json');
    this.options = existsSync(config)
      ? ts.getParsedCommandLineOfConfigFile(config, {}, {
          ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => assert.fail(String(error.messageText)),
        })!.options
      : {};
    const pkg = join(root, 'package.json');
    if (!existsSync(pkg)) return;
    const manifest: { name: string; exports?: Record<string, string | { default?: string }> } = JSON.parse(readFileSync(pkg, 'utf8'));
    for (const [key, entry] of Object.entries(manifest.exports ?? {})) {
      const target = typeof entry === 'string' ? entry : entry.default;
      if (!target?.startsWith('./dist/')) continue;
      const source = 'src/' + target.slice('./dist/'.length);
      this.packageTargets.set(manifest.name + key.slice(1), source);
      this.publicEntries.add(source.replace(/\.js$/u, '.ts'));
    }
  }

  public read(file: string, text: string): SourceDependency[] {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    const from = this.relativePath(file);
    if (from === 'src/kernel/composition/moduleManifest.ts') this.readManifest(source);
    const edges = new Map<string, SourceDependency>();
    const add = (name: ts.Node | undefined, typeOnly: boolean, deferred = false): void => {
      if (!name || !ts.isStringLiteralLike(name)) return;
      const to = this.target(file, name.text);
      if (!to) return;
      const kind = typeOnly ? 'type' : 'runtime';
      const key = kind + ':' + to;
      if (!deferred || !edges.has(key)) edges.set(key, { from, to, kind, deferred });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const clause = ts.isImportDeclaration(node) ? node.importClause : node;
        const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
        const elements = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements : [];
        if (clause?.isTypeOnly || elements.some(el => el.isTypeOnly)) add(node.moduleSpecifier, true);
        // verbatimModuleSyntax 会保留 import { type T } 对应的 import {}，仍可触发运行时环。
        if (!clause?.isTypeOnly && (this.options.verbatimModuleSyntax || !elements.length || elements.some(el => !el.isTypeOnly)
          || (ts.isImportDeclaration(node) && node.importClause?.name))) add(node.moduleSpecifier, false);
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        add(node.argument.literal, true);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        add(node.moduleReference.expression, node.isTypeOnly);
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        add(node.arguments[0], false, node.expression.kind === ts.SyntaxKind.ImportKeyword);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (source.statements.length && source.statements.every(statement => this.isLocalExport(file, statement))) {
      this.namedEntries.add(from);
    }
    return [...edges.values()];
  }

  /** 入口必须指向真实源码，不能借通配转发、缺失文件或第三方包绕过模块归属检查。 */
  private isLocalExport(file: string, statement: ts.Statement): boolean {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause) || !statement.exportClause.elements.length ||
      !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) return false;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) return false;
    const target = this.target(file, specifier);
    return target !== undefined && this.files.has(resolve(this.root, target));
  }

  /** 只读静态清单，不在门禁进程执行启动代码。 */
  private readManifest(source: ts.SourceFile): void {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'moduleOf') {
        const item = node.arguments[0];
        assert.ok(item && ts.isObjectLiteralExpression(item), 'moduleOf 必须使用静态清单');
        const fields = new Map(item.properties.filter(ts.isPropertyAssignment).map(p => [p.name.getText(source), p.initializer]));
        const id = fields.get('id');
        assert.ok(id && ts.isStringLiteral(id) && !this.declared.has(id.text), '模块清单缺少静态 id 或重复');
        const dependencies = new Set<string>();
        for (const key of ['requires', 'optionalRequires']) {
          const list = fields.get(key);
          if (!list && key === 'optionalRequires') continue;
          assert.ok(list && ts.isArrayLiteralExpression(list), `${id.text} 的 ${key} 必须是静态数组`);
          for (const value of list.elements) {
            assert.ok(ts.isStringLiteral(value), '模块依赖必须具名');
            dependencies.add(value.text);
          }
        }
        this.declared.set(id.text, dependencies);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.ok(this.declared.size, '未读到任何模块依赖声明');
  }

  private relativePath(path: string): string {
    return relative(this.root, path).replaceAll('\\', '/');
  }

  private target(file: string, name: string): string | undefined {
    const spec = (this.packageTargets.get(name) ?? name).replaceAll('\\', '/').replace(/(?<=.)[?#].*$/u, '');
    const local = spec.replace(/^@attestkern\/kernel\/(?:dist|src)\//u, 'src/');
    let path: string;
    if (/^\/?src\//u.test(local)) path = resolve(this.root, local.replace(/^\//u, ''));
    else if (local.startsWith('file:')) path = fileURLToPath(local);
    else if (local.startsWith('.') || isAbsolute(local)) path = resolve(dirname(file), local);
    else {
      if (!this.options.paths && !this.options.baseUrl && !name.startsWith('#')) return undefined;
      const result = ts.resolveModuleName(name, file, this.options, ts.sys).resolvedModule;
      if (!result) return undefined;
      path = resolve(result.resolvedFileName);
    }
    const resolved = SourceGraph.resolveSpecifier(file, path, this.files) ?? path;
    const exact = this.paths.get(ts.sys.useCaseSensitiveFileNames ? resolved : resolved.toLowerCase());
    const rel = this.relativePath(exact ?? resolved);
    // 未解析到文件的本地路径仍交给边界检查，不能靠缺文件绕开 core 硬门禁。
    return rel.startsWith('src/') ? rel : undefined;
  }
}
