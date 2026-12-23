import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** 文档和消费检查共用切片来源，包含可独立引用的配置定义。 */
export class ConfigSliceSources {
  public static readonly directories = ['src/kernel/config/slices', 'src/kernel/config/schema'] as const;
  private readonly root: string;

  public constructor(root: string) {
    this.root = resolve(root);
  }

  public files(): readonly string[] {
    return ConfigSliceSources.directories.flatMap(folder => {
      const dir = join(this.root, folder);
      if (!existsSync(dir)) return [];
      return readdirSync(dir).filter(name => name.endsWith('Slice.ts')).map(name => join(dir, name));
    }).sort();
  }
}
