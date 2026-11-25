
/** 安全读取结果：成功带 Buffer 与真实大小；失败带可读原因（不抛错穿透）。 */
export type SafeReadResult =
  | { readonly ok: true; readonly buffer: Buffer; readonly size: number }
  | { readonly ok: false; readonly error: string };
