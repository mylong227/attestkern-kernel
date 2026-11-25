
/** 沙箱 → 宿主的消息（与 `CodeInterpreter` 的 `SandboxMessage` 对称）。 */
export type SandboxToHost =
  | {
      readonly kind: 'call';
      readonly seq: number;
      readonly name: string;
      readonly args: Record<string, unknown>;
    }
  | { readonly kind: 'log'; readonly text: string }
  | { readonly kind: 'done'; readonly ok: boolean; readonly output: string };
