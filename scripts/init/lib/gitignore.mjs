import { writeFileSync } from "node:fs";

import { readTextOrThrow } from "../../lib/read-text-or-throw.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";

const SCRIPTS_TEST_GITIGNORE_PATTERN = "scripts/**/*.test.mjs";

const SCRIPTS_TEST_GITIGNORE_COMMENT =
  "# scripts の node:test 用テストファイルは初期化後のリポジトリーでは追跡しません。";

function assertScriptsTestGitignore(path) {
  readTextOrThrow(path, ValidationError);
}

function ensureScriptsTestGitignore(path) {
  const content = readTextOrThrow(path);
  const lines = content.split(/\r?\n/u);

  if (lines.some((line) => line.trim() === SCRIPTS_TEST_GITIGNORE_PATTERN)) {
    return false;
  }

  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const body = content === "" || content.endsWith("\n") ? content : `${content}${newline}`;
  const block = `${SCRIPTS_TEST_GITIGNORE_COMMENT}${newline}${SCRIPTS_TEST_GITIGNORE_PATTERN}${newline}`;
  writeFileSync(path, `${body}${block}`);

  return true;
}

export { assertScriptsTestGitignore, ensureScriptsTestGitignore, SCRIPTS_TEST_GITIGNORE_PATTERN };
