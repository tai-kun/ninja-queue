import { rmSync, existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { readTextOrThrow } from "../../lib/read-text-or-throw.mjs";
import {
  ROOT,
  dirBasename,
  TEMPLATE_PACKAGES,
  TEMPLATE_WORKSPACE_FILE_NAME,
} from "../../lib/template-constants.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";

function codeWorkspaceEntryPattern(kind) {
  return new RegExp(
    `[ \\t]*\\{[ \\t]*(?:\\r?\\n[ \\t]*)?"name":[ \\t]*"[^"\\r\\n]*",[ \\t]*(?:\\r?\\n[ \\t]*)?"path":[ \\t]*"packages/${kind}",?[ \\t]*(?:\\r?\\n[ \\t]*)?\\},?\\r?\\n`,
    "u",
  );
}

function validateCodeWorkspaceEntry(kind) {
  const oldPath = join(ROOT, TEMPLATE_WORKSPACE_FILE_NAME);
  const content = readTextOrThrow(oldPath, ValidationError);
  const count =
    content.match(new RegExp(codeWorkspaceEntryPattern(kind).source, "gu"))?.length ?? 0;

  if (count !== 1) {
    throw new ValidationError(
      `${oldPath}: packages/${kind} の項目が ${count} 箇所見つかりました（期待値: 1）。テンプレート構成が変わっている可能性があります。`,
    );
  }
}

function updateCodeWorkspace(config) {
  const oldPath = join(ROOT, TEMPLATE_WORKSPACE_FILE_NAME);
  let content = readTextOrThrow(oldPath);

  for (const pkg of TEMPLATE_PACKAGES) {
    const kindPlans = config.packages.filter((item) => item.kind === pkg.kind);
    const pattern = codeWorkspaceEntryPattern(pkg.kind);
    const globalPattern = new RegExp(pattern.source, "gu");
    const count = content.match(globalPattern)?.length ?? 0;

    if (count !== 1) {
      throw new Error(
        `${oldPath}: packages/${pkg.kind} の項目が ${count} 箇所見つかりました（期待値: 1）。`,
      );
    }

    if (kindPlans.length === 0) {
      content = content.replace(pattern, "");
      continue;
    }

    // 引用符で囲む箇所には JSON.stringify を使い、検証済みの値でも構造を壊さないようにします。
    const entries = kindPlans
      .map(
        (plan) =>
          `    {\n      "name": ${JSON.stringify(dirBasename(plan.dir))},\n      "path": ${JSON.stringify(plan.dir)},\n    },\n`,
      )
      .join("");
    content = content.replace(pattern, entries);
  }

  const newPath = join(ROOT, `${config.slug}.code-workspace`);

  if (resolve(newPath) === resolve(oldPath)) {
    writeFileSync(newPath, content);

    return;
  }

  if (existsSync(newPath)) {
    throw new Error(`${newPath} は既に存在します。別のスラグ名にしてください。`);
  }

  try {
    writeFileSync(newPath, content, { flag: "wx" });
  } catch (error) {
    throw new Error(
      `${newPath}: ファイルを書き込めません（競合の可能性があります）。${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  rmSync(oldPath);
}

export { updateCodeWorkspace, codeWorkspaceEntryPattern, validateCodeWorkspaceEntry };
