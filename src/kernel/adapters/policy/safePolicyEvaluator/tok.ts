
// ---------- 词法 ----------

export type Tok =
  | { k: 'lparen' }
  | { k: 'rparen' }
  | { k: 'op'; v: '==' | '!=' | '~' | 'in' }
  | { k: 'and' }
  | { k: 'or' }
  | { k: 'not' }
  | { k: 'str'; v: string }
  | { k: 'num'; v: number }
  | { k: 'bool'; v: boolean }
  | { k: 'ident'; v: string };
