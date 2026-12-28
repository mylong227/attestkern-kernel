/**
 * 从仓库根运行 node scripts/testWhiteBoxCheck.ts。双重断言只计数，只有能解析到
 * src 私有或受保护声明的访问才报错。动态键和已丢失静态类型的对象仍需人工复核。
 */
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-legacy';

const localPath = (file: ts.SourceFile): string => relative('.', file.fileName).replaceAll('\\', '/');
const hidden = (node: ts.Declaration): boolean =>
  (ts.getCombinedModifierFlags(node) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0;

/** 只比较断言前的真实类型和测试试图访问的成员，不把不完整的端口替身视为白盒访问。 */
class TestWhiteBoxCheck {
  private readonly program: ts.Program;
  private readonly findings = new Set<string>();
  private readonly checker: ts.TypeChecker;
  private doubleCasts = 0;

  public constructor(program: ts.Program) {
    this.program = program;
    this.checker = program.getTypeChecker();
  }

  public run(): number {
    const files = this.program.getSourceFiles().filter((file) => localPath(file).startsWith('tests/'));
    if (files.length === 0) {
      process.stderr.write('测试工程中没有 tests 文件\n');
      return 1;
    }
    for (const file of files) this.visit(file);
    for (const finding of this.findings) process.stderr.write(finding + '\n');
    process.stdout.write(`测试双重断言 ${this.doubleCasts} 处，私有或受保护成员命中 ${this.findings.size} 处\n`);
    return this.findings.size === 0 ? 0 : 1;
  }

  private readonly visit = (node: ts.Node): void => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      this.inspectCast(node);
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      this.inspect(node, node.expression, [node.argumentExpression.text]);
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const [target, key] = node.arguments;
      if (target && key && ts.isStringLiteralLike(key) &&
          ['vi.spyOn', 'Reflect.get', 'Reflect.set', 'Object.defineProperty'].includes(node.expression.getText())) {
        this.inspect(node, target, [key.text]);
      }
    }
    ts.forEachChild(node, this.visit);
  };

  private inspectCast(node: ts.AsExpression | ts.TypeAssertion): void {
    if (ts.isAsExpression(node) && ts.isAsExpression(node.expression) &&
        node.expression.type.kind === ts.SyntaxKind.UnknownKeyword) this.doubleCasts++;
    const names = new Set<string>();
    let parent = node.parent;
    while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
    if (ts.isPropertyAccessExpression(parent)) {
      names.add(parent.name.text);
    }
    if (ts.isTypeLiteralNode(node.type) || ts.isTypeReferenceNode(node.type) || ts.isIntersectionTypeNode(node.type)) {
      for (const member of this.checker.getTypeAtLocation(node.type).getProperties()) {
        if (!member.declarations?.some(hidden)) names.add(member.name);
      }
    }
    if (names.size > 0) this.inspect(node, node.expression, names);
  }

  private inspect(site: ts.Node, expression: ts.Expression, names: Iterable<string>): void {
    let target = expression;
    while (ts.isAsExpression(target) || ts.isTypeAssertionExpression(target) ||
           ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target)) {
      target = target.expression;
    }
    const source = this.checker.getTypeAtLocation(target);
    for (const type of source.isUnion() ? source.types : [source]) {
      for (const name of names) {
        for (const declaration of type.getProperty(name)?.declarations ?? []) {
          if (!hidden(declaration)) continue;
          const owner = localPath(declaration.getSourceFile());
          if (!owner.startsWith('src/')) continue;
          const file = site.getSourceFile();
          const line = file.getLineAndCharacterOfPosition(site.getStart()).line + 1;
          this.findings.add(`${localPath(file)}:${line} -> ${owner}#${name}`);
        }
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = ts.getParsedCommandLineOfConfigFile('tsconfig.test.json', {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (error) => process.stderr.write(ts.flattenDiagnosticMessageText(error.messageText, '\n') + '\n'),
  });
  if (!config || config.errors.length > 0) {
    process.stderr.write('无法加载测试工程 tsconfig.test.json\n');
    process.exitCode = 1;
  } else {
    const program = ts.createProgram(config.fileNames, config.options);
    process.exitCode = new TestWhiteBoxCheck(program).run();
  }
}
