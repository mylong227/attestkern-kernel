
/** worker 回传消息。 */
export type BuiltinWasmWorkerMessage =
  | { readonly kind: 'ok'; readonly value: string | null }
  | { readonly kind: 'trap'; readonly reason: string }
  | { readonly kind: 'imports-denied'; readonly imports: readonly string[] }
  | { readonly kind: 'entry-missing'; readonly entry: string };
