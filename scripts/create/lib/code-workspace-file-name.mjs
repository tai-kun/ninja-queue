import { statSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../../lib/template-constants.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";

const CODE_WORKSPACE_SUFFIX = ".code-workspace";

const MONOREPO_SUFFIX = "-monorepo";

function preferredCodeWorkspaceName(rootName) {
  if (typeof rootName !== "string" || !rootName.endsWith(MONOREPO_SUFFIX)) {
    return undefined;
  }

  const slug = rootName.slice(0, -MONOREPO_SUFFIX.length);

  if (slug === "") {
    return undefined;
  }

  const preferred = `${slug}${CODE_WORKSPACE_SUFFIX}`;

  try {
    return statSync(join(ROOT, preferred)).isFile() ? preferred : undefined;
  } catch {
    // 優先ファイルの確認に失敗した場合は、後段の readdirSync による候補探索に任せます。
    return undefined;
  }
}

function listCodeWorkspaceNames() {
  try {
    return readdirSync(ROOT, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(CODE_WORKSPACE_SUFFIX))
      .map((entry) => entry.name)
      .toSorted();
  } catch (error) {
    throw new ValidationError(
      `${ROOT}: ディレクトリーを読み取れません。${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function findCodeWorkspaceFileName(rootName) {
  const preferred = preferredCodeWorkspaceName(rootName);

  if (preferred !== undefined) {
    return preferred;
  }

  const names = listCodeWorkspaceNames();

  if (names.length === 0) {
    throw new ValidationError(
      `${ROOT}: *.code-workspace が見つかりません。mise init を先に実行してください。`,
    );
  }

  return names[0];
}

export { findCodeWorkspaceFileName };
