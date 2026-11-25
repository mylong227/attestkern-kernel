import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

/** 本类启动的子进程形态：stdin 忽略、stdout/stderr 为管道。 */
export type ChromeChild = ChildProcessByStdio<null, Readable, Readable>;
