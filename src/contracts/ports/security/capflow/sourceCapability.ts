
/**
 * 来源能力枚举（M59 CapFlow）：由工具来源信任级（`ToolOutputTrust`）推导的**会话级能力**。
 *
 * - `untrusted-external`：外部网络类工具（web_fetch/web_search/mcp_ 前缀等）与未登记工具的
 *   结果——注入攻击的标准入口；
 * - `untrusted-content`：文件/记忆类工具的结果——内容可能含外部污染或用户之外的第二事实源。
 */
/**
 * 来源能力枚举（M59 CapFlow）：推导自工具来源信任级与检索注入面的**会话级能力**。
 *
 * - `untrusted-external`：外部网络类工具（web_fetch/web_search/mcp_ 前缀等）与未登记工具的
 *   结果——注入攻击的标准入口；
 * - `untrusted-content`：文件/记忆类工具的结果——内容可能含外部污染或用户之外的第二事实源；
 * - `injected-untrusted`（M68）：**检索供给注入面**（M60）注入上下文的片段——内容来自
 *   会话历史/语料，未经本轮工具执行就已进入注意力，独立于工具来源授能力；
 * - `inherited-untrusted`（M105）：**委托边继承标记**（跨代理 provenance 保持，
 *   arXiv 2610.05640）——subagent 派生放行时若父会话携带不可信能力，子树即被标记
 *   「本会话指令信道来自父代合成，可能内嵌工具衍生内容」；标签随委托链保持而非逐
 *   代理重置（信任标签单调只增）。
 */
export type SourceCapability =
  | 'untrusted-external'
  | 'untrusted-content'
  | 'injected-untrusted'
  | 'inherited-untrusted';
