import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { WorkflowStep } from '../../../contracts/ports/autonomy/workflowStep.ts';
import { WriteOwnership } from '../../../foundation/writeOwnership.ts';
import { WorkflowLayerPolicy } from '../workflowLayerPolicy.ts';

/** 在派发前按真实目录与文件身份检查同层写入，无法确定身份时保守串行。 */
export class WorkflowWriteTargets {
  public constructor(private readonly io: Pick<typeof import('node:fs'), 'lstatSync' | 'realpathSync'>) {}

  /** 工作区根已由宿主绑定解析。保留声明路径，避免漏掉对联接目录本身的写入。 */
  public canRunTogether(layer: readonly { readonly step: WorkflowStep; readonly root: string }[]): boolean {
    const files = new Set<string>();
    const projected: { root: string; step: WorkflowStep }[] = [];
    for (const { step, root } of layer) {
      const declared = WriteOwnership.withBackups(step.writes ?? []);
      const writes = [...declared];
      for (const path of declared) {
        const target = this.resolveTarget(root, path);
        if (!target || (target.identity && files.has(target.identity))) return false;
        if (target.identity) files.add(target.identity);
        if (target.path.replaceAll('\\', '/') !== path) writes.push(target.path);
      }
      const current = { ...step, writes };
      for (const { root: base, step: other } of projected) {
        if (relative(root, base) === '') {
          if (WorkflowLayerPolicy.shouldSerialize([current, other])) return false;
        } else if (this.contains(root, base) || this.contains(base, root)) return false;
      }
      projected.push({ root, step: current });
    }
    return true;
  }

  private contains(root: string, path: string): boolean {
    const local = relative(root, path);
    return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
  }

  private resolveTarget(root: string, path: string): { path: string; identity?: string } | undefined {
    const local = path.replaceAll('\\', '/');
    if (!local || local !== local.trim() || local.startsWith('/') || /[:*?]/u.test(local) || local.split('/').includes('..')) return;
    if (local.split('/').some(part => part !== '.' && /[. ]$/u.test(part))) return;
    const absolute = resolve(root, local);
    if (absolute === root || !this.contains(root, absolute)) return;
    try {
      // 新文件尚无身份，先找最近存在的父目录。悬空联接不能当成缺失目录。
      for (let parent = absolute; parent !== root && parent !== dirname(parent); parent = dirname(parent)) {
        const entry = this.io.lstatSync(parent, { bigint: true, throwIfNoEntry: false });
        if (!entry) continue;
        const physical = this.io.realpathSync(parent);
        if (!this.contains(root, physical)) return;
        const stat = entry.isSymbolicLink() ? this.io.lstatSync(physical, { bigint: true }) : entry;
        const target = relative(root, join(physical, relative(parent, absolute)));
        if (stat.isDirectory()) return { path: target };
        if (parent === absolute && stat.isFile()) return { path: target, identity: [stat.dev, stat.ino].join('/') };
        return;
      }
      return { path: relative(root, absolute) };
    } catch {
      return undefined;
    }
  }
}
