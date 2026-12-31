import { readFileSync } from 'node:fs';
import { McpProtocol } from '../dist/protocols/mcp/mcpProtocol.js';
import * as acp from '../dist/protocols/acp/acpProtocol.js';
import { A2aProtocol } from '../dist/embed.js';
import type { AgUiSchemaBaseline } from '../dist/agui.js';

type Level = '已验证支持' | '条件支持' | '明确不支持' | '未验证';
type Probe = readonly [file: string, title: string];
type Operation = {
  protocol: string; channel: string; name: string; condition: string; response: string;
  lifecycle: string; handler: string; level: Level; probe?: Probe;
};

/** 取证口径。只读协议的真实命名与版本，不参与分发、能力发现或权限判断。 */
export class ProtocolCases {
  private readonly operations: Operation[] = [];
  private readonly host = 'contract/protocolEvidence';

  public constructor() {
    this.mcp();
    this.acp();
    this.a2a();
    this.agui();
    this.workbench();
    const keys = this.operations.map(row => [row.protocol, row.channel, row.name, row.condition].join('/'));
    if (keys.length !== new Set(keys).size) throw new Error('重复的协议验证条件');
  }

  public rows(): readonly Operation[] { return this.operations; }

  private mcp(): void {
    const protocol = 'MCP ' + McpProtocol.PROTOCOL_VERSION_V2;
    const supported: Probe = [this.host, 'enabled=true'];
    const absent: Probe = [this.host, 'enabled=false'];
    const adapter = 'protocols/mcp/mcpMethodService';
    const client = 'unit/mcpStatelessClient';
    const service = 'coverage/wave2/protocols-derive/mcpMethodService.coverage';
    const reply = '无取消，一次应答';
    const add = (name: string, condition: string, response: string, probe: Probe,
      level: Level = '条件支持', lifecycle = reply, handler = adapter, channel = '服务端 HTTP') =>
      this.operations.push({ protocol, channel, name, condition, response, probe, level, lifecycle, handler });
    const m = McpProtocol;
    add(m.METHOD_SERVER_DISCOVER, '内置宿主', '版本及实际能力，版本错 -32022', absent, '已验证支持');
    add(m.METHOD_TOOLS_LIST, '内置工具集', '工具描述列表，缺版本 -32602', absent, '已验证支持');
    add(m.METHOD_TOOLS_CALL, '已注册且门禁允许', '文本结果或 isError，未知工具 -32601',
      [this.host, '单次 HTTP 工具调用'], '条件支持', '一次应答，不支持按客户端 ID 取消');
    add(m.NOTIFICATION_CANCELLED, '单次 HTTP tools/call 的客户端 ID', '202，未取消业务调用',
      [this.host, '单次 HTTP 工具调用'], '明确不支持', '通知无应答，原调用只完成一次', 'protocols/mcp/mcpHttpServer');
    add(m.METHOD_TOOLS_CALL, '注入输入处理器', 'input_required 后携带状态继续，缺能力 -32021',
      ['contract/mcpMrtrWiring', 'm9-wiring-mcp-mrtr：'], '条件支持', '每轮一次响应');
    for (const [name, success] of [
      [m.METHOD_RESOURCES_LIST, '资源描述列表'], [m.METHOD_RESOURCES_READ, 'URI 与文本内容'],
      [m.METHOD_RESOURCES_TEMPLATES_LIST, '模板列表，未提供模板可为空'],
      [m.METHOD_PROMPTS_LIST, '提示描述列表'], [m.METHOD_PROMPTS_GET, '文本消息'],
    ] as const) {
      const backend = name.startsWith('resources/') ? 'ResourcePort' : 'PromptPort';
      add(name, backend + ' 已接入', success + '，参数或元信息错误 -32602', supported);
      add(name, '未接入 ' + backend, '发现中无此能力，-32601', absent, '明确不支持');
    }
    for (const name of [m.METHOD_SKILLS_LIST, m.METHOD_SKILLS_GET, m.METHOD_TASKS_GET, m.METHOD_TASKS_UPDATE, m.METHOD_TASKS_CANCEL]) {
      const skills = name.startsWith('skills/');
      add(name, '默认无后端', '无此扩展，-32601', absent, '明确不支持');
      add(name, skills ? '注入技能注册表' : '任务端口及客户端扩展声明',
        skills ? '技能列表或详情，非法名称 -32602' : '任务快照或更新确认，缺能力 -32021',
        [service, skills ? 'skills/*' : 'tasks/*'], '条件支持', skills ? reply : '任务取消走 tasks/cancel', adapter, '服务端 RPC');
    }
    add(m.METHOD_COMPLETION_COMPLETE, '接入补全端口', '提示或资源参数候选，非法参数 -32602',
      [service, 'completion/complete 按声明'], '条件支持', reply, 'protocols/mcp/mcpCompletionService', '服务端 RPC');
    add(m.METHOD_COMPLETION_COMPLETE, '未接入补全端口', '-32601', [service, 'completion/complete 按声明'], '明确不支持');
    add(m.METHOD_RESOURCES_READ, '资源端口返回二进制', 'base64 内容或带 URI 的缺失错误',
      [service, '资源区分二进制'], '条件支持', reply, adapter, '服务端 RPC');
    add(m.METHOD_PROMPTS_GET, '提示端口返回消息列表', '文本、图片、音频或嵌入资源',
      [service, '资源区分二进制'], '条件支持', reply, adapter, '服务端 RPC');
    add(m.METHOD_PROMPTS_GET, '提示端口需要补充输入', '请求状态绑定方法和参数',
      [service, '提示重试绑定方法'], '条件支持', '每轮一次响应', adapter, '服务端 RPC');
    add(m.METHOD_TOOLS_CALL, '成功的工具结果有内容映射', '校验富内容，过滤私有字段',
      [service, '资源区分二进制'], '条件支持', reply, adapter, '服务端 RPC');
    add(m.METHOD_TOOLS_CALL, 'SSE Accept、令牌和进度回调', '进度通知与最终结果共用请求流',
      ['coverage/wave2/protocols-derive/mcpHttpServer.coverage', '工具进度在同一 POST'],
      '条件支持', '断连取消本次调用', 'protocols/mcp/mcpHttpServer', '服务端 HTTP/SSE');
    for (const name of [m.METHOD_INITIALIZE, m.METHOD_PING, m.METHOD_RESOURCES_SUBSCRIBE,
      m.METHOD_RESOURCES_UNSUBSCRIBE]) {
      add(name, '无现代处理器', '-32601', absent, '明确不支持');
    }
    add(m.METHOD_SUBSCRIPTIONS_LISTEN, 'SSE Accept 和过滤器', 'ack 后按条件通知，重复 ID 为 409',
      ['coverage/wave2/protocols-derive/mcpHttpServer.coverage', 'subscriptions/listen：要求'],
      '条件支持', '取消或断连关闭', 'protocols/mcp/mcpHttpServer', '服务端 HTTP/SSE');
    add(m.NOTIFICATION_CANCELLED, '在途请求且归属匹配', '中止执行，不回业务结果',
      ['coverage/final4/protocols/attestkern-400a-mcpServer', '归属一致的取消'], '条件支持',
      '无响应通知', 'protocols/mcp/mcpServer', '服务端接收 RPC');
    for (const name of [m.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED, m.NOTIFICATION_TOOLS_LIST_CHANGED,
      m.NOTIFICATION_PROMPTS_LIST_CHANGED, m.NOTIFICATION_RESOURCES_LIST_CHANGED, m.NOTIFICATION_RESOURCES_UPDATED]) {
      add(name, '订阅匹配且有事件源', '通知，不匹配不投递',
        ['coverage/protocols/mcp/mcpSubscriptionHub', name === m.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED ? 'register：先发' : 'publish：按过滤'],
        '条件支持', '取消后停止', 'protocols/mcp/mcpSubscriptionHub', '服务端发出 RPC');
    }
    for (const [name, title, response] of [
      [m.METHOD_SERVER_DISCOVER, 'discover 是首个请求', '协商版本与能力'],
      [m.METHOD_TOOLS_LIST, 'tools/list 与 tools/call', '工具描述列表'],
      [m.METHOD_TOOLS_CALL, 'tools/list 与 tools/call', '工具调用结果'],
      ...[m.METHOD_RESOURCES_LIST, m.METHOD_RESOURCES_READ, m.METHOD_PROMPTS_LIST, m.METHOD_PROMPTS_GET]
        .map(name => [name, 'resources/prompts/ping', '资源或提示投影']),
      ...[m.METHOD_TASKS_GET, m.METHOD_TASKS_UPDATE, m.METHOD_TASKS_CANCEL].map(name => [name, 'Tasks 结果映射', '任务状态']),
      ...[m.METHOD_SKILLS_LIST, m.METHOD_SKILLS_GET].map(name => [name, 'Skills 列表', '技能列表或详情']),
      [m.METHOD_SUBSCRIPTIONS_LISTEN, 'subscriptions/listen：ack', '确认及通知'],
    ]) {
      const lifecycle = name === m.METHOD_SUBSCRIPTIONS_LISTEN ? 'close 发送取消通知'
        : name === m.METHOD_TOOLS_CALL || name.startsWith('tasks/') ? '支持 AbortSignal，单次应答' : reply;
      add(name, '配置对端及传输端口', response + '，对端错误按 RPC 处理', [client, title], '条件支持', lifecycle,
        'protocols/mcp/mcpStatelessClient', '客户端 RPC');
    }
    for (const name of [m.METHOD_ROOTS_LIST, m.METHOD_SAMPLING_CREATE_MESSAGE, 'elicitation/create']) {
      add(name, '仅作 MRTR 子请求，取决于客户能力', '由输入处理器回填，未配置即拒绝',
        [client, 'MRTR input_required'], '未验证', '无独立请求流', 'protocols/mcp/mcpStatelessClient', '客户端输入');
    }
    add(m.NOTIFICATION_INITIALIZED, '现代会话不要求旧握手', '旧通知忽略', ['coverage/final4/protocols/attestkern-400a-mcpServer', '其它通知'],
      '明确不支持', '无响应通知', 'protocols/mcp/mcpServer', '服务端接收 RPC');
    this.requireDeclared(protocol, Object.entries(m).filter(([key]) =>
      key.startsWith('METHOD_') || key.startsWith('NOTIFICATION_')).map(([, value]) => String(value)));
  }

  private acp(): void {
    const protocol = 'ACP v' + acp.ACP_PROTOCOL_VERSION;
    const life = 'protocols/acp/acpSessionLifecycle';
    const handler = 'protocols/acp/acpServer';
    const harness = 'coverage/wave2/protocols-derive/acpServer.coverage';
    const wire: Probe = ['integration/acpStdioKernel', 'ACP 双向'];
    const add = (name: string, response: string, owner = life, probe: Probe = wire,
      lifecycle = '无取消，一次应答', condition = '已建连并满足认证要求', channel = '接收 stdio') =>
      this.operations.push({ protocol, channel, name, condition, response, lifecycle, handler: owner,
        level: probe === wire ? '已验证支持' : '条件支持', probe });
    add(acp.ACP_METHOD_INITIALIZE, '会话能力与版本，非法参数 -32602', handler, wire, '一次应答', 'v1');
    add(acp.ACP_METHOD_AUTHENTICATE, '确认身份，拒绝 -32000', handler, [harness, 'requireAuth：'], '一次应答', '注入认证器');
    add(acp.ACP_METHOD_LOGOUT, '清除身份', handler, [harness, 'requireAuth：']);
    add(acp.ACP_METHOD_SESSION_NEW, '分配 sessionId，非法工作区 -32602');
    add(acp.ACP_METHOD_SESSION_LIST, '当前连接会话，非法游标 -32602');
    add(acp.ACP_METHOD_SESSION_LOAD, '回放历史再应答，工作区冲突 -32602');
    add(acp.ACP_METHOD_SESSION_RESUME, '仅恢复，不回放，已关闭 -32602');
    add(acp.ACP_METHOD_SESSION_CLOSE, '释放会话，未知会话 -32602');
    add(acp.ACP_METHOD_SESSION_PROMPT, 'stopReason，异常 -32603', handler, wire, 'session/cancel，单一停止原因');
    add(acp.ACP_METHOD_SESSION_CANCEL, '取消目标回合', handler, [harness, 'session/cancel：'], '通知无响应，请求带 ID 则应答');
    add(acp.ACP_METHOD_SESSION_UPDATE, 'sessionId 归属的事件通知', 'protocols/acp/acpEventMapper', wire,
      '按回合结束', '实时事件或 load 回放', '发出 stdio');
    add(acp.ACP_METHOD_REQUEST_PERMISSION, '客户端选择，错误或伪造按拒绝处理', handler, [harness, '权限回包：'],
      '取消或超时结束等待', '需审批调用', '发出 RPC');
    add(acp.ACP_METHOD_ELICITATION_CREATE, '采集回答，非法响应不生效', handler, [harness, '提问上行：'],
      '取消或超时结束等待', '对端支持 elicitation', '发出 RPC');
    this.requireDeclared(protocol, Object.entries(acp).filter(([key]) => key.startsWith('ACP_METHOD_')).map(([, name]) => String(name)));
  }

  private a2a(): void {
    const enabled: Record<string, string> = {
      SendMessage: '提交任务，非法消息 -32602', GetTask: '任务快照，未知或跨租户 -32001',
      ListTasks: '租户内分页列表，非法页 -32602', CancelTask: '已取消，重复取消 -32002',
    };
    for (const name of A2aProtocol.knownMethods()) {
      const supported = Object.hasOwn(enabled, name);
      this.operations.push({
        protocol: 'A2A ' + A2aProtocol.SUPPORTED_VERSIONS.join('/'), name, channel: '服务端 HTTP',
        condition: supported ? '显式版本头，授权租户' : '默认卡片关闭可选能力',
        response: supported ? enabled[name] : name.includes('PushNotification') ? '拒绝 -32003' : '拒绝 -32004',
        lifecycle: name === 'SendMessage' ? '断连或 CancelTask，迟到不得改终态' : '一次应答',
        level: supported ? '已验证支持' : '明确不支持', probe: [this.host, 'R44 A2A'], handler: 'protocols/a2a/a2aTaskService',
      });
    }
  }

  private agui(): void {
    const baseline = JSON.parse(readFileSync('defaults/ag-ui-conformance-baseline.json', 'utf8')) as AgUiSchemaBaseline;
    const mapper = 'coverage/protocols/agui/aguiEventMapper';
    for (const name of baseline.eventTypes) {
      const run = ['RUN_STARTED', 'RUN_FINISHED', 'RUN_ERROR'].includes(name);
      const step = ['STEP_STARTED', 'STEP_FINISHED'].includes(name);
      const activity = name.startsWith('ACTIVITY_');
      const mapped = new Map<string, string>([
        ['TEXT_MESSAGE_START', 'assistant：正文'], ['TEXT_MESSAGE_CONTENT', 'assistant：正文'], ['TEXT_MESSAGE_END', 'assistant：正文'],
        ['REASONING_MESSAGE_START', 'reasoning：非空'], ['REASONING_MESSAGE_CONTENT', 'reasoning：非空'],
        ['REASONING_MESSAGE_END', 'reasoning：非空'], ['TOOL_CALL_START', 'tool_call：START'],
        ['TOOL_CALL_ARGS', 'tool_call：START'], ['TOOL_CALL_END', 'tool_call：START'], ['TOOL_CALL_RESULT', 'tool_result：成功'],
        ['CUSTOM', 'question / turn_diff'], ['MESSAGES_SNAPSHOT', 'messagesSnapshot：'],
        ['STATE_SNAPSHOT', 'todo / plan'], ['STATE_DELTA', 'todo / plan'],
      ]).get(name);
      const probe: Probe | undefined = run ? [this.host, 'R44 AG-UI'] : step ? [mapper, 'step：started']
        : activity ? ['coverage/protocols/agui/aguiActivityMapper', name.endsWith('DELTA') ? 'tool_result →' : 'tool_call →']
        : mapped ? [mapper, mapped] : undefined;
      this.operations.push({
        protocol: 'AG-UI ' + baseline.version, name, channel: '宿主发出事件',
        condition: run || step ? '运行流' : probe ? '对应源事件及必要字段' : '仅基线列名，未证实独立产出',
        response: !probe ? '不承诺产出' : name.startsWith('TOOL_CALL_') ? '按 toolCallId 配对，错序拒绝' : '按序输出，无单帧应答',
        lifecycle: '取消为 RUN_ERROR，单一终态', level: !probe ? '未验证' : run ? '已验证支持' : '条件支持',
        handler: !probe ? 'protocols/agui/agUiConformanceVerifier' : 'protocols/agui/' +
          (run ? 'aguiEventStream' : activity ? 'aguiActivityMapper' : 'aguiEventMapper'), probe,
      });
    }
  }

  private workbench(): void {
    for (const [name, condition, response, title] of [
      ['snapshot', 'view=snapshot 或游标重连', '整体替换旧历史', '重启后无回卷标记'],
      ['resync', '版本变化、跳号或缓冲溢出', '重新获取权威视图', '回放期间的队列发生跳号'],
      ['question', '提问仍未回答', '临时通知，不占持久序号', '旧客户端首次回放期间提问'],
      ['events', '已授权连接', '顺序投递，不向其他连接重播', '取消订阅后到达的活动'],
    ]) this.operations.push({
      protocol: 'Workbench R16', channel: '宿主 SSE', name, condition, response,
      lifecycle: '断连仅停止订阅', handler: 'kernel/workbench/workbenchServer', level: '已验证支持',
      probe: ['contract/workbenchRecovery', title],
    });
  }

  private requireDeclared(protocol: string, declared: string[]): void {
    const checked = new Set(this.operations.filter(item => item.protocol === protocol).map(item => item.name));
    for (const name of declared) if (!checked.has(name)) throw new Error('缺少兼容性判据 ' + protocol + '/' + name);
  }
}
