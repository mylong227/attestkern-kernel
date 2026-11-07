# template-render

实现 render(template, vars)：{{name}} 替换为 vars.name；{{#each items}}...{{/each}} 块对数组逐项渲染（块内 {{.}} 为当前项、{{.field}} 为项字段）。未知变量替换为空串。当前未实现。
