
/** 沙箱发来的消息（与 `codeSandboxWorker.ts` 的协议一一对应）。 */
export type SandboxMessage =
  | {
      readonly kind: 'call';
      readonly seq: number;
      readonly name: string;
      readonly args: Record<string, unknown>;
    }
  | { readonly kind: 'log'; readonly text: string }
  | { readonly kind: 'done'; readonly ok: boolean; readonly output: string };
