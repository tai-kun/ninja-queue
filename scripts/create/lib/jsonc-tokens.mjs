/**
 * @typedef {object} JsoncToken
 * @property {"string" | "punct"} type トークンの種類です。
 * @property {string} value 文字列の値、または `[`・`]`・`{`・`}`・`:`・`,` のいずれかです。
 * @property {number} start トークンの開始位置です。
 * @property {number} end トークンの終了位置です。
 */

function tokenizeJsonc(content) {
  const tokens = [];
  let index = 0;

  while (index < content.length) {
    const char = content[index];

    if (char === "/" && content[index + 1] === "/") {
      const newline = content.indexOf("\n", index + 2);
      index = newline < 0 ? content.length : newline + 1;

      continue;
    }

    if (char === "/" && content[index + 1] === "*") {
      const close = content.indexOf("*/", index + 2);
      index = close < 0 ? content.length : close + 2;

      continue;
    }

    if (char === '"') {
      const start = index;

      index++;

      while (index < content.length) {
        const current = content[index];

        if (current === "\\") {
          index += 2;
          continue;
        }

        if (current === '"') {
          index++;
          break;
        }

        index++;
      }

      const raw = content.slice(start, index);
      let value = raw.slice(1, -1);

      try {
        value = JSON.parse(raw);
      } catch {
        // 不正な文字列は検証で扱えるよう、引用符を除いた生の値のままにします。
      }

      tokens.push({
        end: index,
        type: "string",
        start,
        value,
      });
      continue;
    }

    if ("[]{}:,".includes(char)) {
      tokens.push({
        end: index + 1,
        type: "punct",
        start: index,
        value: char,
      });
    }

    index++;
  }

  return tokens;
}

export { tokenizeJsonc };
