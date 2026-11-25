
/**
 * 浏览器动作端口（ACT-01，2026-10-20）。
 *
 * 为什么单独成端口：`browser_screenshot` 只证明“页面能渲染”，不证明“页面能操作”。
 * 前端任务需要点击/输入/滚动/读取可访问性树/看 console 与失败网络请求；把动作面
 * 抽成端口，工具层只做参数校验与审批分类，执行体可注入假实现做离线判据。
 */

/** 支持的动作类型。 */
export type BrowserActionKind =
  | 'goto'
  | 'click'
  | 'type'
  | 'press'
  | 'scroll'
  | 'wait_for'
  | 'aria_snapshot'
  | 'console'
  | 'network';
