import { spawnSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

import { readJsonFile, updateJsonFile } from "../../lib/file-io.mjs";
import { customizePackage } from "../../lib/package-customization.mjs";
import { writePnpmWorkspacePackages } from "../../lib/pnpm-workspace.mjs";
import {
  ROOT,
  TEMPLATE_SOURCE_ROOT,
  TEMPLATE_WEBSITE_DIR,
  toVscodeWorkspaceEntries,
  TEMPLATE_PACKAGE_GENERATED_DIRS,
} from "../../lib/template-constants.mjs";
import { updateCodeWorkspaceEntries } from "./code-workspace-entries.mjs";
import { validateCreateConfig } from "./create-preflight-validation.mjs";

function copyTemplates(plans) {
  for (const plan of plans) {
    const from = join(ROOT, TEMPLATE_SOURCE_ROOT, plan.kind);

    if (!existsSync(join(from, "package.json"))) {
      throw new Error(
        `${from}: 複製元のテンプレートが見つかりません。mise init を先に実行してください。`,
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

function customizePackages(config) {
  for (const plan of config.packages) {
    customizePackage(plan, {
      owner: config.owner,
      siteUrl: config.homepage,
      homepage: config.homepage,
      repositoryUrl: config.repositoryUrl,
    });
  }
}

function updateRootWorkspaces(dirs) {
  const rootPkg = readJsonFile(join(ROOT, "package.json"));

  if (!Array.isArray(rootPkg.workspaces)) {
    throw new TypeError(`${join(ROOT, "package.json")}: workspaces が配列ではありません。`);
  }

  const hadWebsite = rootPkg.workspaces.includes(TEMPLATE_WEBSITE_DIR);
  const next = [
    ...rootPkg.workspaces.filter((workspace) => workspace !== TEMPLATE_WEBSITE_DIR),
    ...dirs,
    ...(hadWebsite ? [TEMPLATE_WEBSITE_DIR] : []),
  ];
  updateJsonFile(join(ROOT, "package.json"), (data) => {
    data.workspaces = next;
  });

  return next;
}

function sortRootWorkspaces() {
  const script = join(ROOT, "scripts", "sort-workspaces.mjs");

  if (!existsSync(script)) {
    console.warn(
      `${script}: ワークスペースの並べ替えスクリプトが見つかりません。workspaces は現在の順序のままにします。`,
    );

    return false;
  }

  const result = spawnSync(process.execPath, [script, "--fix"], {
    cwd: ROOT,
    stdio: "inherit",
  });

  if (result.error !== undefined) {
    console.warn(`workspaces の並べ替えを実行できませんでした。${result.error.message}`);

    return false;
  }

  if (result.status !== 0) {
    console.warn(
      `workspaces の並べ替えが失敗しました（終了コード: ${result.status ?? "不明"}）。workspaces は現在の順序のままにします。`,
    );

    return false;
  }

  return true;
}

function syncPnpmWorkspaceWithRoot() {
  const rootPkg = readJsonFile(join(ROOT, "package.json"));

  if (!Array.isArray(rootPkg.workspaces)) {
    throw new TypeError(`${join(ROOT, "package.json")}: workspaces が配列ではありません。`);
  }

  writePnpmWorkspacePackages(rootPkg.workspaces);
}

function applyCreate(config) {
  validateCreateConfig(config);

  const dirs = config.packages.map((plan) => plan.dir);

  copyTemplates(config.packages);
  customizePackages(config);

  const workspaces = updateRootWorkspaces(dirs);
  writePnpmWorkspacePackages(workspaces);

  if (sortRootWorkspaces()) {
    syncPnpmWorkspaceWithRoot();
  }

  updateCodeWorkspaceEntries(
    join(ROOT, config.workspacePath),
    toVscodeWorkspaceEntries(config.packages),
  );
}

export { applyCreate };
