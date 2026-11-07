export default {
  meta: { name: 'hello', permissions: [] },
  apply(context) {
    const view = context.services.get('port.tools');
    view.register(
      {
        name: 'plugin_hello',
        description: 'M23 端到端判据插件：经降级视图注册一个工具',
        parameters: { type: 'object', properties: {} },
      },
      async (call) => ({ callId: call.id, ok: true }),
    );
  },
};
