import { setTimeout as delay } from 'node:timers/promises';
import type { AttestKernel } from '../dist/index.js';
import type { ExtraTool } from '../dist/contracts/ports/tool/extraTool.js';
import type { McpServerOptions } from '../dist/contracts/ports/mcp/mcpServerOptions.js';
import type { McpInputRequiredContext, McpInputRequiredDecision } from '../dist/contracts/ports/mcp/mcpInputRequiredPort.js';
import type { McpInputRequestSpec } from '../dist/contracts/ports/mcp/mcpProtocolTypes/mcpInputRequestSpec.js';
import type { McpServerContent } from '../dist/contracts/ports/mcp/mcpServerOptions/mcpServerContent.js';
import { Shape } from '../dist/foundation/shape/shape.js';

/** 官方套件指定的示例数据与工具。只在本地临时宿主中显式安装，不能代替协议服务器。 */
export class ConformanceHost {
  private readonly image = {
    type: 'image', mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  } as const;
  private readonly resource = {
    type: 'resource', resource: { uri: 'test://embedded-resource', mimeType: 'text/plain', text: 'This is an embedded resource content.' },
  } as const;
  private readonly text = 'This is the content of the static text resource.';
  private readonly promptNames = [
    'test_simple_prompt', 'test_prompt_with_arguments', 'test_prompt_with_image',
    'test_prompt_with_embedded_resource', 'test_input_required_result_prompt',
  ];
  private readonly input = {
    name: 'suite-input',
    statelessInputKeys: (name: string) => name === 'test_input_required_result_elicitation' ? ['user_name'] : undefined,
    evaluate: async (context: McpInputRequiredContext) => this.decide(context),
  };
  private readonly samples = new Map<string, readonly McpServerContent[]>([
    ['test_image_content', [this.image]],
    ['test_audio_content', [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACAgg==' }]],
    ['test_embedded_resource', [this.resource]],
    ['test_multiple_content_types', [
      { type: 'text', text: 'Multiple content types test:' }, this.image,
      { type: 'resource', resource: { uri: 'test://mixed-content-resource', mimeType: 'application/json', text: JSON.stringify({ test: 'data', value: 123 }) } },
    ]],
  ]);
  private readonly procedures = [
    'elicitation', 'sampling', 'list_roots', 'request_state', 'multiple_inputs', 'multi_round', 'tampered_state', 'capabilities',
  ].map(kind => 'test_input_required_result_' + kind);

  public tools(server: () => AttestKernel['mcpServe']): ExtraTool[] {
    const names = [
      'test_simple_text', 'test_tool_with_progress', 'test_error_handling', 'test_logging_tool',
      'test_missing_capability', 'test_streaming_elicitation', 'test_trigger_tool_change', 'test_trigger_prompt_change',
      ...this.samples.keys(), ...this.procedures,
    ];
    return names.map(name => ({
      definition: { name, description: 'MCP conformance: ' + name, parameters: { type: 'object', properties: {} } },
      handler: async (call, context) => {
        const callId = call.id;
        if (name === 'test_error_handling') return { callId, ok: false, error: 'This tool intentionally returns an error for testing' };
        if (name === 'test_trigger_tool_change') server()?.server.mcp.notifyToolsChanged();
        if (name === 'test_trigger_prompt_change') server()?.server.mcp.notifyPromptsChanged();
        if (name === 'test_tool_with_progress') {
          context.reportProgress?.(0, 100);
          for (const progress of [50, 100]) {
            await delay(50, undefined, { signal: context.signal });
            context.reportProgress?.(progress, 100);
          }
        }
        const output = name === 'test_simple_text' ? 'This is a simple text response for testing.' : name + ' completed';
        return { callId, ok: true, output };
      },
    }));
  }

  public ports(): Pick<McpServerOptions, 'resources' | 'prompts' | 'inputRequired' | 'completions' | 'toolContent'> {
    return {
      inputRequired: this.input,
      toolContent: call => this.samples.get(call.name),
      resources: {
        name: 'suite-resources',
        list: async () => [
          { uri: 'test://static-text', name: 'Text', description: 'Text example', mimeType: 'text/plain' },
          { uri: 'test://static-binary', name: 'PNG', description: 'Binary example', mimeType: 'image/png' },
        ],
        templates: async () => [{ name: 'Data', uriTemplate: 'test://template/{id}/data', mimeType: 'application/json' }],
        read: async uri => {
          if (uri === 'test://static-text') return { uri, mimeType: 'text/plain', text: this.text };
          if (uri === 'test://static-binary') return { uri, mimeType: 'image/png', blob: this.image.data };
          const id = /^test:\/\/template\/([^/]+)\/data$/u.exec(uri)?.[1];
          return id ? { uri, mimeType: 'application/json', text: JSON.stringify({ id, templateTest: true, data: 'Data for ID: ' + id }) } : undefined;
        },
      },
      prompts: {
        name: 'suite-prompts', inputRequired: this.input,
        list: async () => this.promptNames.map(name => ({
          name, description: 'MCP conformance: ' + name,
          arguments: (name.endsWith('_arguments') ? ['arg1', 'arg2'] : name.endsWith('_resource') ? ['resourceUri'] : [])
            .map(key => ({ name: key, required: true })),
        })),
        get: async (name, args) => {
          if (name === 'test_simple_prompt') return 'This is a simple prompt for testing.';
          if (name === 'test_prompt_with_arguments') {
            return "Prompt with arguments: arg1='" + String(args['arg1']) + "', arg2='" + String(args['arg2']) + "'";
          }
          if (name === 'test_prompt_with_image') return [
            { role: 'user', content: this.image },
            { role: 'user', content: { type: 'text', text: 'Please analyze the image above.' } },
          ];
          if (name === 'test_prompt_with_embedded_resource') return [
            { role: 'user', content: { type: 'resource', resource: {
              uri: String(args['resourceUri']), mimeType: 'text/plain', text: 'Embedded resource content for testing.',
            } } },
            { role: 'user', content: { type: 'text', text: 'Please process the embedded resource above.' } },
          ];
          throw new RangeError('Unknown prompt');
        },
      },
      completions: {
        complete: async ({ argument }) => {
          const values = ['paris', 'park', 'party', 'pastry'].filter(value => value.startsWith(argument.value));
          return { values, total: values.length, hasMore: false };
        },
      },
    };
  }

  private ask(field: string, message: string): McpInputRequestSpec {
    return { method: 'elicitation/create', params: { message, requestedSchema: {
      type: 'object', properties: { [field]: { type: field === 'ok' ? 'boolean' : 'string' } }, required: [field],
    } } };
  }

  private decide(context: McpInputRequiredContext): McpInputRequiredDecision {
    const name = context.call.name;
    const prefix = 'test_input_required_result_';
    if (!name.startsWith(prefix) && name !== 'test_missing_capability' && name !== 'test_streaming_elicitation') {
      return { kind: 'allow' };
    }
    const kind = name === 'test_missing_capability' ? 'sampling' : name.slice(prefix.length);
    const answers = context.inputResponses ?? {};
    const user = this.ask('name', 'What is your name?');
    const sample = { method: 'sampling/createMessage', params: {
      messages: [{ role: 'user', content: { type: 'text', text: kind === 'multiple_inputs' ? 'Generate a greeting' : 'What is the capital of France?' } }],
      maxTokens: kind === 'multiple_inputs' ? 50 : 100,
    } };
    const roots = { method: 'roots/list', params: {} };
    const requests: Record<string, McpInputRequestSpec> = {};
    const saved = context.state?.['name'];
    switch (kind) {
      case 'capabilities':
        if (context.clientCapabilities.sampling) requests['capital_question'] = sample;
        if (context.clientCapabilities.roots) requests['client_roots'] = roots;
        if (context.clientCapabilities.elicitation) requests['user_name'] = user;
        break;
      case 'prompt': requests['user_context'] = this.ask('context', 'What context should the prompt use?'); break;
      case 'request_state': requests['confirm'] = this.ask('ok', 'Please confirm'); break;
      case 'sampling': requests['capital_question'] = sample; break;
      case 'list_roots': requests['client_roots'] = roots; break;
      case 'multiple_inputs': Object.assign(requests, { user_name: user, greeting: sample, client_roots: roots }); break;
      case 'multi_round':
        if (typeof saved === 'string') requests['step2'] = this.ask('color', 'What is your favorite color?');
        else requests['step1'] = user;
        break;
      default: requests['user_name'] = user;
    }
    if (!Object.keys(requests).every(key => Shape.isObject(answers[key]))) {
      return { kind: 'input_required', inputRequests: requests, state: context.state ?? { stage: 1 } };
    }
    const first = answers['step1'] ?? answers['user_name'] ?? answers['user_context'];
    const content = Shape.isObject(first) && Shape.isObject(first['content']) ? first['content'] : {};
    if (kind === 'multi_round' && typeof saved !== 'string') {
      return { kind: 'input_required', inputRequests: { step2: this.ask('color', 'What is your favorite color?') },
        state: { name: String(content['name'] ?? '') } };
    }
    if (kind === 'prompt') return { kind: 'respond', output: 'Context: ' + String(content['context']) };
    return { kind: 'respond', output: 'Hello, ' + String(content['name'] ?? saved ?? 'client') + '!' };
  }
}
