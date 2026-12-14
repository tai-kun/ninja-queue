import { join } from "node:path";

import { readTextOrThrow } from "../../lib/read-text-or-throw.mjs";
import {
  ROOT,
  BLUME_REPO_KEY,
  BLUME_OWNER_KEY,
  TEMPLATE_SITE_URL,
  TEMPLATE_COPYRIGHT,
  TEMPLATE_PROJECT_NAME,
  BLUME_PROJECT_KEY_TYPO,
  BLUME_PROJECT_KEY_FIXED,
} from "../../lib/template-constants.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";

/**
 * @typedef {object} TextReplacement
 * @property {string} path 対象ファイルのパスです。
 * @property {string} from 置換元の文字列です。
 * @property {string} to 置換先の文字列です。
 * @property {number} expected 期待される出現件数です。
 */
function collectStaticReplacements(config) {
  const siteUrl = `https://${config.owner}.github.io/${config.repo}`;

  return [
    {
      to: `# ${config.project}`,
      from: `# ${TEMPLATE_PROJECT_NAME}`,
      path: join(ROOT, "README.md"),
      expected: 1,
    },
    {
      to: `${siteUrl}/`,
      from: TEMPLATE_SITE_URL,
      path: join(ROOT, "README.md"),
      expected: 1,
    },
    {
      to: `const GITHUB_REPO = ${JSON.stringify(config.repo)};`,
      from: BLUME_REPO_KEY,
      path: join(ROOT, "website", "blume.config.ts"),
      expected: 1,
    },
    {
      to: `const GITHUB_OWNER = ${JSON.stringify(config.owner)};`,
      from: BLUME_OWNER_KEY,
      path: join(ROOT, "website", "blume.config.ts"),
      expected: 1,
    },
    {
      // プロジェクト名は日本語・スペース・記号を含み得るため、YAML の plain scalar として壊れないよう二重引用符で囲みます。
      to: `title: ${JSON.stringify(config.project)}`,
      from: `title: ${TEMPLATE_PROJECT_NAME}`,
      path: join(ROOT, "website", "docs", "index.mdx"),
      expected: 1,
    },
    {
      to: `title: ${JSON.stringify(config.project)}`,
      from: `title: ${TEMPLATE_PROJECT_NAME}`,
      path: join(ROOT, "website", "docs", "en", "index.mdx"),
      expected: 1,
    },
    {
      to: `Copyright (c) 2026-present, ${config.owner}`,
      from: TEMPLATE_COPYRIGHT,
      path: join(ROOT, "LICENSE"),
      expected: 1,
    },
  ];
}

function resolveBlumeProjectFrom() {
  const path = join(ROOT, "website", "blume.config.ts");
  const content = readTextOrThrow(path, ValidationError);

  const typoCount = content.split(BLUME_PROJECT_KEY_TYPO).length - 1;
  const fixedCount = content.split(BLUME_PROJECT_KEY_FIXED).length - 1;

  if (typoCount + fixedCount !== 1) {
    throw new ValidationError(
      `${path}: プロジェクト名の定義が ${typoCount + fixedCount} 箇所見つかりました（期待値: 1）。テンプレート構成が変わっている可能性があります。`,
    );
  }

  return typoCount === 1 ? BLUME_PROJECT_KEY_TYPO : BLUME_PROJECT_KEY_FIXED;
}

export { resolveBlumeProjectFrom, collectStaticReplacements };
