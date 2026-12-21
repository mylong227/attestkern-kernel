import type { Stats } from 'node:fs';

/** 根目录沿用 stat 语义，子项只用 lstat，避免跟随符号链接。 */
export interface CorpusWalkFiles {
  readonly statSync: (path: string) => Pick<Stats, 'isDirectory'>;
  readonly readdirSync: (path: string) => readonly string[];
  readonly lstatSync: (path: string) => Pick<Stats, 'isSymbolicLink' | 'isDirectory' | 'isFile' | 'size'>;
}
