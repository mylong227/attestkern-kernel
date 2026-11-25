
/** 浏览器截图不可用的类别（决定给模型的可执行建议）。 */
export type BrowserUnavailableKind =
  'chrome-missing' | 'cdp-unreachable' | 'cdp-timeout' | 'unknown';
