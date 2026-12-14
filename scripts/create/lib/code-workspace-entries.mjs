import { writeFileSync } from "node:fs";

import { readTextOrThrow } from "../../lib/read-text-or-throw.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";
import {
  findFoldersArray,
  collectFolderPaths,
  findFolderEntryTokenIndex,
} from "./folders-array.mjs";

function renderFolderEntries(entries, entryIndent, fieldIndent, eol) {
  return entries
    .map(
      (entry) =>
        `${entryIndent}{${eol}${fieldIndent}"name": ${JSON.stringify(entry.name)},${eol}${fieldIndent}"path": ${JSON.stringify(entry.path)},${eol}${entryIndent}},`,
    )
    .join(eol);
}

function lineIndent(content, index) {
  const lineStart = content.lastIndexOf("\n", index - 1) + 1;
  const prefix = content.slice(lineStart, index);
  const match = /^[ \t]*/u.exec(prefix);

  return match === null ? "" : match[0];
}

function validateCodeWorkspaceFile(path) {
  const content = readTextOrThrow(path, ValidationError);

  if (findFoldersArray(content) === undefined) {
    throw new ValidationError(
      `${path}: "folders" 配列が見つかりません。VS Code ワークスペースの構成を確認してください。`,
    );
  }
}

function renderInsertedEntries(content, folders, additions, eol) {
  const closeToken = folders.tokens[folders.closeTokenIndex];
  const lastToken = folders.tokens[folders.closeTokenIndex - 1];

  if (lastToken === undefined || closeToken === undefined || lastToken.start < folders.openIndex) {
    throw new Error(
      `"folders" 配列の構造を解析できません。VS Code ワークスペースの構成を確認してください。`,
    );
  }

  const lineStart = content.lastIndexOf("\n", folders.closeIndex - 1) + 1;
  const closePrefix = content.slice(lineStart, folders.closeIndex);
  const closeIndent = /^[ \t]*$/u.test(closePrefix)
    ? closePrefix
    : lineIndent(content, folders.openIndex);
  const entryIndent = `${closeIndent}  `;
  const fieldIndent = `${entryIndent}  `;

  // テンプレートの並びに合わせて、website の直前に追加します。
  const websiteTokenIndex = findFolderEntryTokenIndex(folders, "website");

  if (websiteTokenIndex !== undefined) {
    const websiteToken = folders.tokens[websiteTokenIndex];
    const previousToken = folders.tokens[websiteTokenIndex - 1];
    const websiteLineStart = content.lastIndexOf("\n", websiteToken.start - 1) + 1;
    const websiteIndent = content.slice(websiteLineStart, websiteToken.start);

    if (
      previousToken !== undefined &&
      (previousToken.value === "[" || previousToken.value === ",") &&
      /^[ \t]*$/u.test(websiteIndent)
    ) {
      const rendered = renderFolderEntries(additions, websiteIndent, `${websiteIndent}  `, eol);

      return {
        inserted: `${rendered}${eol}`,
        insertionPoint: websiteLineStart,
      };
    }
  }

  const insertionPoint = lastToken.end;
  const gap = content.slice(insertionPoint, folders.closeIndex);
  const needsComma = lastToken.value !== "[" && lastToken.value !== ",";
  let inserted = needsComma ? "," : "";
  inserted += eol + renderFolderEntries(additions, entryIndent, fieldIndent, eol);

  if (!/[\r\n]/u.test(gap)) {
    inserted += eol + closeIndent;
  }

  return {
    inserted,
    insertionPoint,
  };
}

function appendCodeWorkspaceEntries(content, entries) {
  const folders = findFoldersArray(content);

  if (folders === undefined) {
    throw new Error(
      `"folders" 配列が見つかりません。VS Code ワークスペースの構成を確認してください。`,
    );
  }

  const existing = new Set(collectFolderPaths(folders));
  const additions = entries.filter((entry) => !existing.has(entry.path));

  if (additions.length === 0) {
    return content;
  }

  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const { inserted, insertionPoint } = renderInsertedEntries(content, folders, additions, eol);

  return content.slice(0, insertionPoint) + inserted + content.slice(insertionPoint);
}

function updateCodeWorkspaceEntries(path, entries) {
  const content = readTextOrThrow(path);
  const next = appendCodeWorkspaceEntries(content, entries);

  if (next !== content) {
    writeFileSync(path, next);
  }
}

export { validateCodeWorkspaceFile, appendCodeWorkspaceEntries, updateCodeWorkspaceEntries };
