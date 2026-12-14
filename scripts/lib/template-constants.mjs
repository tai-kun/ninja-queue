import { resolve } from "node:path";

/**
 * @typedef {object} PackagePlan
 * @property {TemplateKind} kind 元になったテンプレートの種類です。
 * @property {string} name 新しいパッケージ名です。
 * @property {string} dir リポジトリールートからの新しい配置先です。
 */
/**
 * @typedef {object} TemplatePackage
 * @property {TemplateKind} kind パッケージの種類です。
 * @property {string} title 選択肢に表示する名前です。
 * @property {string} description 選択肢に表示する説明です。
 */
/**
 * @typedef {"server-client" | "server-client-react" | "client" | "client-react" | "server"} TemplateKind
 */
const ROOT = resolve(import.meta.dirname, "..", "..");

const TEMPLATE_SOURCE_ROOT = "scripts/templates";

/**
 * @type {TemplatePackage[]}
 */
const TEMPLATE_PACKAGES = [
  {
    kind: "server-client",
    title: "両対応",
    description: "サーバーとクライアントの両方で動作するパッケージです。",
  },
  {
    kind: "server-client-react",
    title: "両対応（React）",
    description: "React を使い、サーバーとクライアントの両方で動作するパッケージです。",
  },
  {
    kind: "client",
    title: "クライアントのみ",
    description: "ブラウザーでのみ動作するパッケージです。",
  },
  {
    kind: "client-react",
    title: "クライアントのみ（React）",
    description: "React を使い、ブラウザーでのみ動作するパッケージです。",
  },
  {
    kind: "server",
    title: "サーバーのみ",
    description: "サーバーサイドでのみ動作するパッケージです。",
  },
];

const TEMPLATE_PROJECT_NAME = "ts-template";
const TEMPLATE_OWNER_NAME = "tai-kun";

const TEMPLATE_WEBSITE_DIR = "website";
const TEMPLATE_SITE_URL = `https://${TEMPLATE_OWNER_NAME}.github.io/${TEMPLATE_PROJECT_NAME}/`;

const TEMPLATE_HOMEPAGE = `https://${TEMPLATE_OWNER_NAME}.github.io/${TEMPLATE_PROJECT_NAME}/`;

const TEMPLATE_REPO_URL = `git+https://github.com/${TEMPLATE_OWNER_NAME}/${TEMPLATE_PROJECT_NAME}.git`;
const TEMPLATE_COPYRIGHT = `Copyright (c) 2026-present, ${TEMPLATE_OWNER_NAME}`;
const TEMPLATE_WORKSPACE_FILE_NAME = `${TEMPLATE_PROJECT_NAME}.code-workspace`;

const TEMPLATE_PACKAGE_DIRS = TEMPLATE_PACKAGES.map((pkg) => `packages/${pkg.kind}`);

const TEMPLATE_EXPECTED_WORKSPACES = [...TEMPLATE_PACKAGE_DIRS, TEMPLATE_WEBSITE_DIR];

const TEMPLATE_PACKAGE_GENERATED_DIRS = [".history", "coverage", "dist", "node_modules"];

const TEMPLATE_ONLY_PATHS = [
  ".github/workflows/template-e2e.yml",
  "scripts/ci/e2e-init.mjs",
  "scripts/ci/snapshots",
];

const BLUME_PROJECT_KEY_TYPO = `const PROJET_NAME = "${TEMPLATE_PROJECT_NAME}";`;
const BLUME_PROJECT_KEY_FIXED = `const PROJECT_NAME = "${TEMPLATE_PROJECT_NAME}";`;
const BLUME_REPO_KEY = `const GITHUB_REPO = "${TEMPLATE_PROJECT_NAME}";`;
const BLUME_OWNER_KEY = `const GITHUB_OWNER = "${TEMPLATE_OWNER_NAME}";`;

const PACKAGE_KIND_CANDIDATES = TEMPLATE_PACKAGES.map((pkg) => pkg.kind).join("、");

function dirForPackageName(name) {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;

  return `packages/${base}`;
}

function dirBasename(dir) {
  return dir.slice(dir.lastIndexOf("/") + 1);
}

function toVscodeWorkspaceEntries(plans) {
  return plans.map((plan) => ({
    name: dirBasename(plan.dir),
    path: plan.dir,
  }));
}

function formatPnpmWorkspacePackages(dirs) {
  const single = `packages: [${dirs.map((dir) => JSON.stringify(dir)).join(", ")}]`;

  if (single.length <= 100) {
    return single;
  }

  return `packages:\n  [\n${dirs.map((dir) => `    ${JSON.stringify(dir)},`).join("\n")}\n  ]`;
}

function templateSourceDir(kind) {
  return `${TEMPLATE_SOURCE_ROOT}/${kind}`;
}

function templateKindIndex(kind) {
  return TEMPLATE_PACKAGES.findIndex((pkg) => pkg.kind === kind);
}

/**
 * 種類を持つ要素をテンプレート定義順に並べ替えます（同じ種類内は元の順序を保ちます）。
 * @template {{ kind: TemplateKind }} T
 * @param {T[]} items 並べ替える要素です。
 * @returns {T[]} 並べ替えた新しい配列です。
 */
function sortByTemplateOrder(items) {
  return items.toSorted((a, b) => templateKindIndex(a.kind) - templateKindIndex(b.kind));
}

function defaultPackageName(kind, scope) {
  return scope === "" ? kind : `${scope}/${kind}`;
}

export {
  ROOT,
  dirBasename,
  BLUME_REPO_KEY,
  BLUME_OWNER_KEY,
  dirForPackageName,
  TEMPLATE_HOMEPAGE,
  TEMPLATE_PACKAGES,
  TEMPLATE_REPO_URL,
  TEMPLATE_SITE_URL,
  templateSourceDir,
  defaultPackageName,
  TEMPLATE_COPYRIGHT,
  sortByTemplateOrder,
  TEMPLATE_ONLY_PATHS,
  TEMPLATE_SOURCE_ROOT,
  TEMPLATE_WEBSITE_DIR,
  TEMPLATE_PACKAGE_DIRS,
  TEMPLATE_PROJECT_NAME,
  BLUME_PROJECT_KEY_TYPO,
  BLUME_PROJECT_KEY_FIXED,
  PACKAGE_KIND_CANDIDATES,
  toVscodeWorkspaceEntries,
  formatPnpmWorkspacePackages,
  TEMPLATE_EXPECTED_WORKSPACES,
  TEMPLATE_WORKSPACE_FILE_NAME,
  TEMPLATE_PACKAGE_GENERATED_DIRS,
};
