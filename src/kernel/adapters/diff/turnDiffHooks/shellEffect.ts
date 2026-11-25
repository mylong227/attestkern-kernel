
/** shell 命令对工作区的影响分类（变更追踪用）。 */
export type ShellEffect =
  | { readonly kind: 'delete'; readonly path: string }
  | { readonly kind: 'mutate' }
  | { readonly kind: 'readonly' };
