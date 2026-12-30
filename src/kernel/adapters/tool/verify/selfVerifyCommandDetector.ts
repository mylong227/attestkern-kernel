import { closeSync, existsSync, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from 'node:fs';
import { WorkspaceGuard } from '../../../util/api/workspace.ts';
import { TestEvidenceVerdict } from './testEvidenceVerdict.ts';
import { VerificationScope } from '../../../../foundation/verificationScope.ts';
import { JavascriptEvidence } from './selfVerifyCommandDetector/javascriptEvidence.ts';
import { VerificationEvidence } from './selfVerifyCommandDetector/verificationEvidence.ts';
import type { VerificationPlan } from '../../../../contracts/ports/runtime/completionGate/verificationPlan.ts';
import { VerificationProbe } from './selfVerifyCommandDetector/verificationProbe.ts';

/** 原有自验入口保持根目录和原工具链。多包计划只提供建议，不向任何执行路径授予权限。 */
export class SelfVerifyCommandDetector {
  public constructor(private readonly open: (root: string) => VerificationProbe | undefined) {}

  public detect(workspaceRoot: string): string | undefined {
    try {
      return this.open(workspaceRoot)?.detect();
    } catch {
      return undefined;
    }
  }

  /** 显式命令只能来自宿主配置。目录与路径相对真实工作区根，计划不是覆盖证明。 */
  public boundPlan(workspaceRoot: string, paths: readonly string[], explicitCommand?: string): VerificationPlan {
    const plan = this.plan(workspaceRoot, paths, explicitCommand);
    const checks = plan.checks.map(check => JSON.stringify({ ...check, paths: [...check.paths].sort() })).sort();
    const gaps = plan.gaps.map(gap => JSON.stringify(gap)).sort();
    const planId = TestEvidenceVerdict.commandId(JSON.stringify([plan.schemaVersion, checks, gaps]));
    return { ...plan, planId };
  }

  public plan(workspaceRoot: string, paths: readonly string[], explicitCommand?: string): VerificationPlan {
    if (!paths.length) return this.unavailable('no-inputs');
    if (paths.length > VerificationScope.MAX_PATHS) return this.unavailable('input-limit');
    const probe = this.open(workspaceRoot);
    if (!probe) return this.unavailable('workspace-unavailable');

    const command = explicitCommand?.trim();
    const checks = new Map<string, VerificationPlan['checks'][number] & { paths: string[] }>();
    const gaps: VerificationPlan['gaps'][number][] = [];
    const seen = new Set<string>();
    let segments = 0;
    for (const [index, raw] of paths.entries()) {
      let path: string | undefined;
      try {
        path = probe.input(raw);
        if (path) {
          segments += path.split('/').length;
          if (segments > 512) return this.unavailable('input-limit');
        }
      } catch {
        path = undefined;
      }
      if (!path) {
        gaps.push({ path: '<input-' + index + '>', reason: 'unsafe-path' });
        continue;
      }
      if (seen.has(path)) continue;
      seen.add(path);
      const configuration = this.configuration(path);
      const shared = configuration ||
        /(^|\/)(?:(?:shared|common)(?:[-_][^/]+)?|libs|packages\/[^/]+|\.github\/workflows)\//i.test(path);
      if (shared) {
        gaps.push({ path, reason: 'shared-input' });
      }
      if (!command && configuration) continue;
      try {
        const selected = command ? { directory: '.', command } : probe.suggest(path);
        if (typeof selected === 'string') {
          gaps.push({ path, reason: selected });
          continue;
        }
        if (!shared && probe.unresolvedImpact(selected.directory)) gaps.push({ path, reason: 'shared-input' });
        const key = selected.directory + '\0' + selected.command;
        const check = checks.get(key);
        if (check) {
          check.paths.push(path);
        } else {
          checks.set(key, {
            ...selected, source: command ? 'configured' : 'detected', authorization: 'required', paths: [path],
          });
        }
      } catch {
        gaps.push({ path, reason: 'unreadable-evidence' });
      }
    }
    return { schemaVersion: 1, checks: [...checks.values()], gaps };
  }

  private unavailable(reason: VerificationPlan['gaps'][number]['reason']): VerificationPlan {
    return { schemaVersion: 1, checks: [], gaps: [{ path: '.', reason }] };
  }

  /** 不遍历依赖图。共享输入影响其他包的范围交由宿主补充检查。 */
  private configuration(path: string): boolean {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    return [
      'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml',
      'yarn.lock', 'bun.lock', 'bun.lockb', '.npmrc', '.yarnrc', '.yarnrc.yml', 'turbo.json', 'nx.json',
      'cargo.toml', 'cargo.lock', 'go.mod', 'go.sum', 'go.work', 'pyproject.toml', 'poetry.lock', 'uv.lock',
      'pytest.ini', 'tox.ini', 'setup.cfg', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'makefile',
    ].includes(name) || /^(?:requirements.*\.txt|tsconfig.*\.json|.+\.config\..+)$/.test(name);
  }
}

export const selfVerifyCommandDetector = new SelfVerifyCommandDetector((workspaceRoot) => {
  if (!workspaceRoot?.trim()) return undefined;
  try {
    const root = realpathSync(workspaceRoot);
    if (!lstatSync(root).isDirectory()) return undefined;
    const files = new VerificationEvidence(root, new WorkspaceGuard(root), {
      existsSync, lstatSync, openSync, fstatSync, readSync, closeSync, opendirSync,
    });
    return new VerificationProbe(files, new JavascriptEvidence(files));
  } catch {
    return undefined;
  }
});
