import { type SpawnOptions } from "node:child_process";

/** 进程运行选项：透传 `SpawnOptions`，并允许 `encoding`（控制 stdout/stderr 合并为字符串还是 Buffer）。 */
export interface RunProcessOptions extends SpawnOptions {
  /** 输出编码；传 `'utf8'` 时 stdout/stderr 为字符串，否则为 Buffer。 */
  readonly encoding?: BufferEncoding | 'buffer';
  /** 喂给子进程 stdin 的内容（`spawn` 接受，类型层补丁）。 */
  readonly input?: string | Buffer | NodeJS.TypedArray;
  /**
   * stdout / stderr 各自的最大字节数（默认 10 MiB，与 `spawnSync` 的 maxBuffer 语义对齐）。
   * 超限即强杀子进程并返回带 `error` 的结果（避免无界输出撑爆堆）。
   */
  readonly maxBufferBytes?: number;
}
