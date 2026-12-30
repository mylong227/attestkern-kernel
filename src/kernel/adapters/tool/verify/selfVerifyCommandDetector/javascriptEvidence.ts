import type { VerificationEvidence } from './verificationEvidence.ts';

/** 只提取 test、工作区声明和包管理器类型。项目给出的脚本或版本串绝不拼进命令。 */
export class JavascriptEvidence {
  public constructor(private readonly files: VerificationEvidence) {}

  public inspect(directory: string): {
    readonly manifest: boolean;
    readonly test: boolean;
    readonly workspace?: boolean;
    readonly locked?: boolean;
    readonly manager?: 'npm' | 'pnpm' | 'yarn';
    readonly problem?: 'manager-conflict' | 'unsupported-manager' | 'invalid-manifest';
  } {
    const managers = new Set<'npm' | 'pnpm' | 'yarn'>();
    if (this.files.file(directory, 'package-lock.json') || this.files.file(directory, 'npm-shrinkwrap.json')) {
      managers.add('npm');
    }
    if (this.files.file(directory, 'pnpm-lock.yaml') || this.files.file(directory, 'pnpm-workspace.yaml')) {
      managers.add('pnpm');
    }
    if (this.files.file(directory, 'yarn.lock')) managers.add('yarn');
    const raw = this.files.read(directory, 'package.json');
    const manifest = raw !== undefined;
    if (managers.size > 1) return { manifest, test: false, problem: 'manager-conflict' };
    if (this.files.file(directory, 'bun.lock') || this.files.file(directory, 'bun.lockb')) {
      return { manifest, test: false, problem: 'unsupported-manager' };
    }

    const [lock] = managers;
    const parsed = this.parse(raw);
    if (!parsed) {
      return lock ? { manifest, test: false, problem: 'invalid-manifest', manager: lock } :
        { manifest, test: false, problem: 'invalid-manifest' };
    }
    const declared = parsed.packageManager;
    if (declared !== undefined) {
      const name = typeof declared === 'string' ? /^(npm|pnpm|yarn)(?:@[^\s@]+)?$/.exec(declared)?.[1] : undefined;
      if (name !== 'npm' && name !== 'pnpm' && name !== 'yarn') {
        return { manifest, test: false, problem: 'unsupported-manager' };
      }
      managers.add(name);
    }
    if (managers.size > 1) return { manifest, test: false, problem: 'manager-conflict' };
    const test = typeof parsed.scripts?.test === 'string' && parsed.scripts.test.trim() !== '';
    const [manager] = managers;
    const workspace = parsed.workspaces !== undefined;
    return manager ? { manifest, test, workspace, manager, locked: lock !== undefined } : { manifest, test, workspace };
  }

  private parse(raw: string | undefined): {
    readonly packageManager?: unknown;
    readonly workspaces?: unknown;
    readonly scripts?: { readonly test?: unknown };
  } | undefined {
    if (raw === undefined) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
}
