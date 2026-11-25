
/** GET /api/config 载荷。 */
export interface WorkbenchConfig {
  /** 工作台地址（与宿主监听信息一致）。 */
  workbenchUrl: string;
  /** 工作台访问令牌（与宿主监听信息一致）。 */
  token: string;
}
