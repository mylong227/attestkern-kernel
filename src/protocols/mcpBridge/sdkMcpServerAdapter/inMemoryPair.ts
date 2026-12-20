import { Client } from "@modelcontextprotocol/client";

/** 内存往返连接句柄：client 端 + 双端断开器。 */
export interface InMemoryPair {
  /** 官方 SDK 客户端（已连接，可直接 listTools/callTool）。 */
  readonly client: Client;
  /** 断开双端连接。 */
  readonly close: () => Promise<void>;
}
