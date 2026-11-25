
// ---------- 语法（递归下降） ----------

export type Ast =
  | { t: 'or'; l: Ast; r: Ast }
  | { t: 'and'; l: Ast; r: Ast }
  | { t: 'not'; e: Ast }
  | { t: 'cmp'; op: '==' | '!=' | '~' | 'in'; l: Ast; r: Ast }
  | { t: 'val'; v: string | number | boolean }
  | { t: 'ident'; name: string };
