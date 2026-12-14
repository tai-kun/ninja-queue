import { tokenizeJsonc } from "./jsonc-tokens.mjs";

/**
 * @typedef {object} FoldersArray
 * @property {import("./jsonc-tokens.mjs").JsoncToken[]} tokens 解析したトークンの一覧です。
 * @property {number} openTokenIndex `[` のトークン位置です。
 * @property {number} closeTokenIndex 対応する `]` のトークン位置です。
 * @property {number} openIndex `[` の文字位置です。
 * @property {number} closeIndex `]` の文字位置です。
 */

function findFoldersArray(content) {
  const tokens = tokenizeJsonc(content);

  for (let i = 0; i < tokens.length; i++) {
    const key = tokens[i];
    const colon = tokens[i + 1];
    const open = tokens[i + 2];

    if (
      key?.type !== "string" ||
      key.value !== "folders" ||
      colon?.type !== "punct" ||
      colon.value !== ":" ||
      open?.type !== "punct" ||
      open.value !== "["
    ) {
      continue;
    }

    let depth = 0;

    for (let j = i + 2; j < tokens.length; j++) {
      const token = tokens[j];

      if (token.type !== "punct") {
        continue;
      }

      if (token.value === "[" || token.value === "{") {
        depth++;
        continue;
      }

      if (token.value === "]" || token.value === "}") {
        depth--;

        if (depth === 0) {
          if (token.value !== "]") {
            return;
          }

          return {
            tokens,
            openIndex: open.start,
            closeIndex: token.start,
            openTokenIndex: i + 2,
            closeTokenIndex: j,
          };
        }

        if (depth < 0) {
          return;
        }
      }
    }
  }
}

function collectFolderPaths(folders) {
  const paths = [];

  for (let i = folders.openTokenIndex + 1; i < folders.closeTokenIndex; i++) {
    const key = folders.tokens[i];
    const colon = folders.tokens[i + 1];
    const value = folders.tokens[i + 2];

    if (
      key?.type === "string" &&
      key.value === "path" &&
      colon?.value === ":" &&
      value?.type === "string"
    ) {
      paths.push(value.value);
    }
  }

  return paths;
}

function findFolderEntryTokenIndex(folders, path) {
  let depth = 0;
  let entryStart;

  for (let i = folders.openTokenIndex + 1; i < folders.closeTokenIndex; i++) {
    const token = folders.tokens[i];

    if (token.type !== "punct") {
      continue;
    }

    if (token.value === "{") {
      if (depth === 0) {
        entryStart = i;
      }

      depth++;
      continue;
    }

    if (token.value === "[") {
      depth++;
      continue;
    }

    if (token.value === "}" || token.value === "]") {
      depth--;

      if (depth === 0 && entryStart !== undefined) {
        const entryEnd = i;

        for (let j = entryStart; j < entryEnd; j++) {
          const key = folders.tokens[j];
          const colon = folders.tokens[j + 1];
          const value = folders.tokens[j + 2];

          if (
            key?.type === "string" &&
            key.value === "path" &&
            colon?.value === ":" &&
            value?.type === "string" &&
            value.value === path
          ) {
            return entryStart;
          }
        }

        entryStart = undefined;
      }
    }
  }
}

export { findFoldersArray, collectFolderPaths, findFolderEntryTokenIndex };
