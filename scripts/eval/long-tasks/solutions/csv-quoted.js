// parseCsv：RFC4180 风格——引号字段内逗号/换行不切分，"" 转义，引号内原样保留。
const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let fieldQuoted = false;
  let index = 0;
  const endField = () => {
    row.push(field);
    field = "";
    fieldQuoted = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  while (index < text.length) {
    const ch = text[index];
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"'; // "" → 一个字面引号
          index += 2;
        } else {
          inQuotes = false;
          index += 1;
        }
      } else {
        field += ch; // 引号内原样保留（含 \r\n、逗号）
        index += 1;
      }
      continue;
    }
    if (ch === '"' && field === "" && !fieldQuoted) {
      inQuotes = true;
      fieldQuoted = true;
      index += 1;
      continue;
    }
    if (ch === ",") {
      endField();
      index += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      endRow();
      index += ch === "\r" && text[index + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch;
    index += 1;
  }
  // 收尾：末尾换行已收行，不再产生空行；有残留字段/已引字段才补一行。
  if (field !== "" || fieldQuoted || row.length > 0) {
    endRow();
  }
  return rows;
};

module.exports = { parseCsv };
