/** 安全文件访问失败码（机读；调用方映射为产品文案）。 */
export type WorkspaceSafeFsErrorCode =
  | 'outside_workspace'
  | 'missing'
  | 'not_file'
  | 'too_large'
  | 'io_error';
