import { Shape } from './shape/shape.ts';

/** 文件只有在逐次写入的前后摘要连续时才可自动撤销。null 表示文件不存在。 */
export class WriteOwnership {
  private static readonly digest = Shape.nullable(Shape.matching(/^[0-9a-f]{64}$/u));
  public static readonly valid = Shape.arrayOf(Shape.objectOf({
    path: Shape.isString, before: WriteOwnership.digest, after: WriteOwnership.digest,
  }));

  public static backupPath(path: string): string {
    return path + '.bak';
  }

  public static withBackups(paths: readonly string[]): readonly string[] {
    return [...new Set([...paths, ...paths.map(path => this.backupPath(path))])];
  }

  public static covers(
    path: string,
    range: { readonly before: string | null; readonly after: string | null },
    changes: readonly { readonly path: string; readonly before: string | null; readonly after: string | null }[],
  ): boolean {
    let expected = range.before;
    let observed = false;
    for (const change of changes) {
      if (change.path !== path) continue;
      if (change.before !== expected) return false;
      expected = change.after;
      observed = true;
    }
    return observed && expected === range.after;
  }
}
