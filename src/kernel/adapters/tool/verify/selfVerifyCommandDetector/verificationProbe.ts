import { extname, join, posix } from 'node:path';
import type { JavascriptEvidence } from './javascriptEvidence.ts';
import type { TestSymptomRule } from './testSymptomRule.ts';
import type { VerificationEvidence } from './verificationEvidence.ts';
import type { VerificationPlan } from '../../../../../contracts/ports/runtime/completionGate/verificationPlan.ts';

/** 一次只读探测。传统自动入口只看根目录，多包建议才会沿受影响路径查找。 */
export class VerificationProbe {
  private readonly javascript = new Map<string, ReturnType<JavascriptEvidence['inspect']>>();

  public constructor(
    private readonly files: VerificationEvidence,
    private readonly js: JavascriptEvidence,
  ) {}

  public detect(): string | undefined {
    const root = this.files.root;
    const evidence = this.inspect(root);
    // 自动执行路径不切换工具链。pnpm/yarn 包含潜在的 Corepack 联网行为。
    if (evidence.problem === 'manager-conflict' || evidence.problem === 'unsupported-manager' ||
        (evidence.manager && evidence.manager !== 'npm')) return undefined;
    if (evidence.test) return 'npm test';
    for (const rule of this.rules) {
      const family = this.rules.filter(other => other.extensions[0] === rule.extensions[0]);
      if (rule !== family[0]) continue;
      try {
        const selected = this.select(root, family);
        if (selected) return selected === 'manager-conflict' ? undefined : selected.command;
      } catch {
        if (family.length > 1) return undefined;
        // 保留旧入口的跨语言回退，单个不可读的证据不视为命中。
        continue;
      }
    }
    return undefined;
  }

  public input(path: string): string | undefined {
    return this.files.input(path);
  }

  /** 只探测包边界，不声称已经遍历反向依赖。 */
  public unresolvedImpact(directory: string): boolean {
    if (directory === '.') return false;
    const root = this.files.root;
    return this.inspect(root).workspace === true || this.files.file(root, 'pnpm-workspace.yaml')
      || this.files.file(root, 'lerna.json') || this.files.file(root, 'nx.json') || this.files.file(root, 'turbo.json');
  }

  private select(root: string, rules: readonly TestSymptomRule[]): TestSymptomRule | 'manager-conflict' | undefined {
    const matches = rules.filter(rule => rule.matches(root));
    return matches.length > 1 ? 'manager-conflict' : matches[0];
  }

  public suggest(path: string): Pick<VerificationPlan['checks'][number], 'directory' | 'command'> |
      VerificationPlan['gaps'][number]['reason'] {
    const extension = extname(path).toLowerCase();
    if (/^\.[cm]?[jt]sx?$/.test(extension)) return this.javascriptSuggestion(posix.dirname(path));
    const rules = this.rules.filter((rule) => rule.extensions.includes(extension));
    if (!rules.length) return 'unsupported-file';
    for (let directory = posix.dirname(path); ; directory = posix.dirname(directory)) {
      const absolute = join(this.files.root, directory);
      const selected = this.select(absolute, rules);
      if (selected === 'manager-conflict') return selected;
      if (selected) return { directory, command: selected.command };
      if (directory === '.' || (extension === '.py' && this.files.file(absolute, 'pyproject.toml'))) {
        return 'no-test-command';
      }
    }
  }

  /** 最近的包决定测试脚本，最近的明确管理器证据决定命令。不能把无测试脚本的子包交给父包。 */
  private javascriptSuggestion(start: string): ReturnType<VerificationProbe['suggest']> {
    let directory: string | undefined;
    let relative = start;
    let manager: ReturnType<JavascriptEvidence['inspect']>['manager'];
    for (;;) {
      const evidence = this.inspect(join(this.files.root, relative));
      if (evidence.problem) return evidence.problem;
      if (directory === undefined && evidence.manifest) {
        if (!evidence.test) return 'no-test-command';
        directory = relative;
      }
      if (evidence.manager) {
        // 不借下级目录的锁运行上级脚本。自带锁的子包可独立，否则声明还须与继承的锁一致。
        if (directory === undefined) return 'no-test-command';
        if (manager && manager !== evidence.manager) return 'manager-conflict';
        manager = evidence.manager;
        if (evidence.locked) break;
      }
      if (relative === '.') break;
      relative = posix.dirname(relative);
    }
    return directory ? { directory, command: (manager ?? 'npm') + ' test' } : 'no-test-command';
  }

  private inspect(directory: string): ReturnType<JavascriptEvidence['inspect']> {
    const previous = this.javascript.get(directory);
    if (previous) return previous;
    const evidence = this.js.inspect(directory);
    this.javascript.set(directory, evidence);
    return evidence;
  }

  private readonly rules: readonly TestSymptomRule[] = [
    {
      command: 'pytest -q',
      extensions: ['.py'],
      matches: (root) => this.hasPythonTestSymptom(root),
    },
    {
      command: 'cargo test',
      extensions: ['.rs'],
      matches: (root) => this.files.file(root, 'Cargo.toml'),
    },
    {
      command: 'go test ./...',
      extensions: ['.go'],
      matches: (root) => this.files.file(root, 'go.mod'),
    },
    {
      command: 'mvn -q test',
      extensions: ['.java', '.kt'],
      matches: (root) => this.files.file(root, 'pom.xml'),
    },
    {
      command: 'gradle test',
      extensions: ['.java', '.kt'],
      matches: (root) => this.files.file(root, 'build.gradle') || this.files.file(root, 'build.gradle.kts'),
    },
    {
      command: 'bundle exec rspec',
      extensions: ['.rb'],
      matches: (root) => this.files.file(root, 'Gemfile') &&
        (this.files.file(root, '.rspec') || this.files.directory(root, 'spec')),
    },
    {
      command: 'dotnet test',
      extensions: ['.cs'],
      matches: (root) => this.files.hasFileMatching(root, '.', /\.(sln|csproj)$/i),
    },
    {
      command: 'make test',
      extensions: ['.c', '.cc', '.cpp', '.h', '.hpp'],
      matches: (root) => /^test[ \t]*:(?!=)/m.test(this.files.read(root, 'Makefile') ?? ''),
    },
  ];

  private hasPythonTestSymptom(root: string): boolean {
    const testFile = /^(?:test_.*|.*_test)\.py$/i;
    return this.files.file(root, 'pytest.ini') || this.files.file(root, 'conftest.py') ||
      /\[(?:pytest|tox)\]/i.test(this.files.read(root, 'tox.ini') ?? '') ||
      /\[tool:pytest\]/i.test(this.files.read(root, 'setup.cfg') ?? '') ||
      /pytest/i.test(this.files.read(root, 'pyproject.toml') ?? '') ||
      this.files.hasFileMatching(root, 'tests', testFile) || this.files.hasFileMatching(root, 'test', testFile);
  }
}
