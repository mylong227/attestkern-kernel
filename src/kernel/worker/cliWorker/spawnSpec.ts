
/**
 * spawn 形态：目标命令、参数、环境、shell 标志与临时资源清理。
 */
export interface SpawnSpec {
  readonly command: string;
  readonly args: string[];
  readonly env: NodeJS.ProcessEnv;
  readonly shell: boolean;
  readonly cleanup: () => void;
}
