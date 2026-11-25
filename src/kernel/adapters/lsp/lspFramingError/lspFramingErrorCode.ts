
/**
 * LSP stdio 分帧被拒的原因码。
 *
 * 两种上限（头窗口 / 声明帧长）都表示「连接已不可信」，调用方需要机读区分它们与
 * 进程退出、请求超时等其它失败，故收敛为同一错误类上的稳定码。
 */
export type LspFramingErrorCode = 'header-too-large' | 'frame-too-large';
