import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { parseCsv } = require2("./src/index.js");

// 1) 普通单行。
const r1 = parseCsv("a,b,c");
if (JSON.stringify(r1) !== JSON.stringify([["a", "b", "c"]])) {
  throw new Error("普通单行解析不符：" + JSON.stringify(r1));
}

// 2) 引号内的逗号不切列。
const r2 = parseCsv('"x,y",z');
if (JSON.stringify(r2) !== JSON.stringify([["x,y", "z"]])) throw new Error("引号内逗号被切列");

// 3) "" 转义为一个字面引号。
const r3 = parseCsv('"he said ""hi""",ok');
if (JSON.stringify(r3) !== JSON.stringify([['he said "hi"', "ok"]])) {
  throw new Error("\"\" 应转义为一个字面引号：" + JSON.stringify(r3));
}

// 4) 引号内换行不切行（原样保留）；\r\n 切行；末尾换行无空行。
const r4 = parseCsv('"multi\nline",b\r\nc,d\r\n');
if (JSON.stringify(r4) !== JSON.stringify([["multi\nline", "b"], ["c", "d"]])) {
  throw new Error("引号内换行/\\r\\n 切行/末尾换行不符：" + JSON.stringify(r4));
}

// 5) 引号内 \r\n 原样保留（先全文归一再解析的写法会挂）。
const r5 = parseCsv('"p\r\nq",x');
if (JSON.stringify(r5) !== JSON.stringify([["p\r\nq", "x"]])) {
  throw new Error("引号内 \\r\\n 必须原样保留：" + JSON.stringify(r5));
}

// 6) 空字段与空引号字段。
const r6 = parseCsv('a,,c\r\n"",b\r\n');
if (JSON.stringify(r6) !== JSON.stringify([["a", "", "c"], ["", "b"]])) {
  throw new Error("空字段/空引号字段不符：" + JSON.stringify(r6));
}

// 7) 多行字段 + 无末尾换行 + 多行。
const r7 = parseCsv('h1,h2\r\n"line1\nline2",v\r\n"tail"');
if (JSON.stringify(r7) !== JSON.stringify([["h1", "h2"], ["line1\nline2", "v"], ["tail"]])) {
  throw new Error("多行字段/无末尾换行不符：" + JSON.stringify(r7));
}

// 8) 空输入。
if (JSON.stringify(parseCsv("")) !== "[]") throw new Error("空输入应得 []");

// 9) \n 行分隔 + 末尾无换行。
const r9 = parseCsv("a\nb,c");
if (JSON.stringify(r9) !== JSON.stringify([["a"], ["b", "c"]])) {
  throw new Error("\\n 切行不符：" + JSON.stringify(r9));
}
console.log('csv-quoted ok');
