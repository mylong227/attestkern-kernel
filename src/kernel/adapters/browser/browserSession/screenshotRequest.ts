
/** 截图请求（参数已由工具层校验/夹紧）。 */
export interface ScreenshotRequest {
  /** 目标地址（http / https / data）。 */
  readonly url: string;
  /** 视口宽（像素）。 */
  readonly width: number;
  /** 视口高（像素）。 */
  readonly height: number;
  /** 是否截取整个可滚动区域（否则只截视口）。 */
  readonly fullPage: boolean;
  /** 页面加载完成后的额外等待毫秒数（给动画/异步渲染留时间）。 */
  readonly waitMs: number;
}
