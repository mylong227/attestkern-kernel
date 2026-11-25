
/** 握手（父 → Worker）。 */
export interface PluginWorkerHello {
  readonly v: 1;
  readonly kind: 'hello';
  readonly session: string;
  readonly nonce: string;
  readonly plugin: { readonly name: string; readonly version: string };
}
