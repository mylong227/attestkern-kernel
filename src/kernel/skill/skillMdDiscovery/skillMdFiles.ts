import type { Dirent, Stats } from 'node:fs';

/** 工作区技能发现只需枚举子目录、判断文件类型和读取 UTF-8 文本。 */
export interface SkillMdFiles {
  readonly readdirSync: (path: string, options: { withFileTypes: true }) => readonly Pick<Dirent, 'name' | 'isDirectory'>[];
  readonly existsSync: (path: string) => boolean;
  readonly statSync: (path: string) => Pick<Stats, 'isFile'>;
  readonly readFileSync: (path: string, encoding: 'utf8') => string;
}
