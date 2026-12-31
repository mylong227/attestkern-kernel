import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** 绑定构建输入和实际运行的 JS。记录只存在本机临时目录，不随 npm 包发布。 */
export class ConformanceBuild {
  private readonly path: string;
  private readonly root: string;

  public constructor(root: string) {
    this.root = resolve(root);
    const key = createHash('sha256').update(this.root).digest('hex');
    this.path = join(tmpdir(), 'attestkern-conformance-' + key + '.json');
  }

  public inputs(): string {
    return this.digest(['src', 'defaults'], [
      'tsconfig.json', 'package.json', 'scripts/build.ts',
      'scripts/conformanceRun.ts', 'scripts/conformanceHost.ts', 'scripts/conformanceEvidence.ts',
    ]);
  }

  public record(before: string): void {
    const build = this.identity();
    if (before !== build.inputs) throw new Error('构建期间输入发生变化，请重新构建');
    writeFileSync(this.path, JSON.stringify(build), { mode: 0o600 });
  }

  public verify() {
    const build = this.identity();
    if (!existsSync(this.path) || readFileSync(this.path, 'utf8') !== JSON.stringify(build)) {
      throw new Error('未找到与当前输入和 dist 匹配的构建记录。请在同一临时目录环境执行 npm run build');
    }
    return build;
  }

  public revision(): string {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: this.root, encoding: 'utf8', timeout: 5_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return 'unknown';
    }
  }

  private identity() {
    return { inputs: this.inputs(), runtime: this.digest(['dist'], []), node: process.version };
  }

  private digest(folders: string[], other: string[]): string {
    const hash = createHash('sha256');
    const paths = folders.flatMap(folder => readdirSync(join(this.root, folder), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && (folder !== 'dist' || (!entry.name.endsWith('.map') && !entry.name.endsWith('.d.ts'))))
      .map(entry => join(entry.parentPath, entry.name)));
    for (const path of paths.concat(other.map(name => join(this.root, name))).sort()) {
      const bytes = readFileSync(path);
      hash.update(JSON.stringify([path.slice(this.root.length + 1).replaceAll('\\', '/'), bytes.length])).update(bytes);
    }
    return hash.digest('hex');
  }
}
