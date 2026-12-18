/** 最小 HTTP 传输端口（只用到 POST + JSON）。 */
export interface RekorV2Transport {
  /** @returns HTTP 响应形状（ok/status/json）。 */
  post(url: string, body: unknown): Promise<{
    readonly ok: boolean;
    readonly status: number;
    readonly json: () => Promise<unknown>;
  }>;
}
