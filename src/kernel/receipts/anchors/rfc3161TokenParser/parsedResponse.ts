import { DerElement } from "../derElement.ts";

/** PKIStatusInfo（只取 status；其余字段允许存在但忽略）。 */
export interface ParsedResponse {
  readonly status: number;
  readonly statusName: string;
  readonly token: DerElement | undefined;
}
