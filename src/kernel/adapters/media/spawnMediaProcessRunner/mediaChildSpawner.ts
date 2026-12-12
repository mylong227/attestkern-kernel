import type { SpawnedMediaChild } from "./spawnedMediaChild.ts";

/** 子进程启动函数（注入缝）：缺省即 `node:child_process.spawn`。 */
export type MediaChildSpawner = (
  command: string,
  args: readonly string[],
  options?: { readonly windowsVerbatimArguments?: boolean },
) => SpawnedMediaChild;
