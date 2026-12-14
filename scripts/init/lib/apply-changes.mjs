import { spawnSync } from "node:child_process";
import { cpSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

import { readJsonFile, updateJsonFile } from "../../lib/file-io.mjs";
import { customizePackage, customizeTemplatePackage } from "../../lib/package-customization.mjs";
import { writePnpmWorkspacePackages } from "../../lib/pnpm-workspace.mjs";
import {
  ROOT,
  TEMPLATE_PACKAGES,
  templateSourceDir,
  TEMPLATE_ONLY_PATHS,
  TEMPLATE_SOURCE_ROOT,
  TEMPLATE_WEBSITE_DIR,
  BLUME_PROJECT_KEY_TYPO,
  TEMPLATE_PACKAGE_GENERATED_DIRS,
} from "../../lib/template-constants.mjs";
import { replaceOrThrow } from "../../lib/text-replacements.mjs";
import { ensureScriptsTestGitignore } from "./gitignore.mjs";
import { validateApplyConfig } from "./preflight-validation.mjs";
import { resolveBlumeProjectFrom, collectStaticReplacements } from "./static-replacements.mjs";
import { removeTemplateOnlySection } from "./template-docs.mjs";
import { updateCodeWorkspace } from "./vscode-workspace.mjs";

function moveTemplatesToScripts() {
  const destinationRoot = join(ROOT, TEMPLATE_SOURCE_ROOT);
  mkdirSync(destinationRoot, { recursive: true });

  for (const pkg of TEMPLATE_PACKAGES) {
    const from = join(ROOT, "packages", pkg.kind);

    if (!existsSync(from)) {
      continue;
    }

    const to = join(destinationRoot, pkg.kind);

    if (existsSync(to)) {
      throw new Error(`${to}: テンプレートの移動先が既に存在します。`);
    }

    cpSync(from, to, {
      filter: (src) => !TEMPLATE_PACKAGE_GENERATED_DIRS.includes(basename(src)),
      recursive: true,
    });
    rmSync(from, {
      force: true,
      recursive: true,
    });
    console.log(`移動しました: packages/${pkg.kind} → ${TEMPLATE_SOURCE_ROOT}/${pkg.kind}`);
  }
}

function copySelectedTemplates(plans) {
  for (const plan of plans) {
    const from = join(ROOT, TEMPLATE_SOURCE_ROOT, plan.kind);

    if (!existsSync(from)) {
      throw new Error(
        `${from}: 複製元のテンプレートが見つかりません。テンプレートの移動に失敗した可能性があります。`,
      );
    }

    const to = join(ROOT, plan.dir);

    if (existsSync(to)) {
      throw new Error(`${plan.dir}: 配置先は既に存在します。別の名前にしてください。`);
    }

    cpSync(from, to, {
      filter: (src) => !TEMPLATE_PACKAGE_GENERATED_DIRS.includes(basename(src)),
      recursive: true,
    });
    console.log(`作成しました: ${plan.dir}（${TEMPLATE_SOURCE_ROOT}/${plan.kind} から）`);
  }
}

function removeTemplateOnlyPaths() {
  for (const relPath of TEMPLATE_ONLY_PATHS) {
    const target = join(ROOT, relPath);

    if (!existsSync(target)) {
      continue;
    }

    rmSync(target, {
      force: true,
      recursive: true,
    });
    console.log(`削除しました: ${relPath}`);
  }
}

function sortWorkspaces() {
  const script = join(ROOT, "scripts", "sort-workspaces.mjs");

  if (!existsSync(script)) {
    throw new Error(`${script}: ワークスペースの並べ替えスクリプトが見つかりません。`);
  }

  const result = spawnSync(process.execPath, [script, "--fix"], {
    cwd: ROOT,
    stdio: "inherit",
  });

  if (result.error !== undefined) {
    throw new Error(`workspaces の並べ替えを実行できませんでした。${result.error.message}`, {
      cause: result.error,
    });
  }

  if (result.status !== 0) {
    throw new Error(
      `workspaces の並べ替えが失敗しました（終了コード: ${result.status ?? "不明"}）。`,
    );
  }
}

function applyConfig(config) {
  validateApplyConfig(config);

  const dirs = config.packages.map((plan) => plan.dir);
  const siteUrl = `https://${config.owner}.github.io/${config.repo}`;
  const siteUrlWithSlash = `${siteUrl}/`;
  const repoUrl = `git+https://github.com/${config.owner}/${config.repo}.git`;

  // テンプレートは初期化後も mise create で使えるよう、scripts/templates に残します。
  // scripts/init・scripts/create と同様に Git の管理対象へ含め、fresh clone でも追加できる状態にします。
  moveTemplatesToScripts();

  copySelectedTemplates(config.packages);

  updateJsonFile(join(ROOT, "package.json"), (data) => {
    data.name = `${config.slug}-monorepo`;
    data.workspaces = [...dirs, TEMPLATE_WEBSITE_DIR];
  });

  // 検証フェーズと同じ判定で再検査し、BOM や CRLF を壊さないよう書式はそのまま置換します。
  writePnpmWorkspacePackages([...dirs, TEMPLATE_WEBSITE_DIR]);

  for (const item of collectStaticReplacements(config)) {
    replaceOrThrow(item.path, item.from, item.to, item.expected);
  }

  removeTemplateOnlySection(join(ROOT, "README.md"));
  removeTemplateOnlyPaths();
  ensureScriptsTestGitignore(join(ROOT, ".gitignore"));

  const blumePath = join(ROOT, "website", "blume.config.ts");
  let blumeProjectFrom;

  try {
    blumeProjectFrom = resolveBlumeProjectFrom();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    throw new Error(detail, { cause: error });
  }

  const blumeVar = blumeProjectFrom === BLUME_PROJECT_KEY_TYPO ? "PROJET_NAME" : "PROJECT_NAME";
  replaceOrThrow(
    blumePath,
    blumeProjectFrom,
    `const ${blumeVar} = ${JSON.stringify(config.project)};`,
  );

  for (const pkg of TEMPLATE_PACKAGES) {
    customizeTemplatePackage(templateSourceDir(pkg.kind), {
      owner: config.owner,
      siteUrl: siteUrlWithSlash,
      homepage: siteUrlWithSlash,
      repositoryUrl: repoUrl,
    });
  }

  for (const plan of config.packages) {
    customizePackage(plan, {
      owner: config.owner,
      siteUrl: siteUrlWithSlash,
      homepage: siteUrlWithSlash,
      repositoryUrl: repoUrl,
    });
  }

  sortWorkspaces();
  const sortedRootPackage = readJsonFile(join(ROOT, "package.json"));
  const sortedWorkspaces = sortedRootPackage.workspaces;

  if (!Array.isArray(sortedWorkspaces) || sortedWorkspaces.some((dir) => typeof dir !== "string")) {
    throw new Error(`${join(ROOT, "package.json")}: workspaces が文字列の配列ではありません。`);
  }

  writePnpmWorkspacePackages(sortedWorkspaces);
  updateCodeWorkspace(config);
}

export { applyConfig };
