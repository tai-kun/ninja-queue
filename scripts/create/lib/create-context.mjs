import { existsSync } from "node:fs";
import { join } from "node:path";

import { readJsonFile } from "../../lib/file-io.mjs";
import {
  ROOT,
  TEMPLATE_PACKAGES,
  TEMPLATE_SOURCE_ROOT,
  TEMPLATE_WEBSITE_DIR,
} from "../../lib/template-constants.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";
import { readWorkspacePackageNames } from "../../lib/workspace-checks.mjs";
import { findCodeWorkspaceFileName } from "./code-workspace-file-name.mjs";

/**
 * @typedef {object} CreateContext
 * @property {import("../../lib/template-constants.mjs").TemplatePackage[]} availablePackages scripts/templates に実在するテンプレートの一覧です。
 * @property {string} owner 既存パッケージの repository.url から求めた GitHub オーナー名です。
 * @property {string} homepage 既存パッケージの homepage です。
 * @property {string} repositoryUrl 既存パッケージの repository.url です。
 * @property {string} scope 既存パッケージ名から推測したスコープです。`@` 付き、または空文字列です。
 * @property {string} workspacePath 更新する `*.code-workspace` の相対パスです。
 * @property {string[]} existingNames 既存ワークスペースのパッケージ名です。
 */

function ownerFromRepositoryUrl(repositoryUrl) {
  const normalized = repositoryUrl
    .replace(/^git\+/u, "")
    .replace(/^ssh:\/\/git@github\.com\//u, "https://github.com/")
    .replace(/^git@github\.com:/u, "https://github.com/")
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "");
  const match = /^https?:\/\/github\.com\/(?<owner>[^/]+)\/(?<repo>[^/]+)$/u.exec(normalized);
  const owner = match?.groups?.owner;

  if (owner === undefined || owner === "") {
    throw new ValidationError(
      `repository.url（${repositoryUrl}）から GitHub のオーナー名を読み取れません。既存パッケージの設定を確認してください。`,
    );
  }

  return owner;
}

function readProjectMetadata(workspaces) {
  const names = [];
  let metadata;

  for (const workspace of workspaces) {
    if (workspace === TEMPLATE_WEBSITE_DIR) {
      continue;
    }

    const pkgPath = join(ROOT, String(workspace), "package.json");

    if (!existsSync(pkgPath)) {
      continue;
    }

    const data = readJsonFile(pkgPath);

    if (typeof data.name === "string" && data.name !== "") {
      names.push(data.name);
    }

    if (metadata !== undefined) {
      continue;
    }

    if (typeof data.homepage !== "string" || data.homepage === "") {
      throw new ValidationError(
        `${pkgPath}: homepage が見つかりません。既存パッケージの設定を確認してください。`,
      );
    }

    const repository = data.repository;

    if (
      typeof repository !== "object" ||
      repository === null ||
      Array.isArray(repository) ||
      typeof repository.url !== "string" ||
      repository.url === ""
    ) {
      throw new ValidationError(
        `${pkgPath}: repository.url が見つかりません。既存パッケージの設定を確認してください。`,
      );
    }

    metadata = {
      homepage: data.homepage,
      repositoryUrl: repository.url,
    };
  }

  if (metadata === undefined) {
    throw new ValidationError(
      `${join(ROOT, "package.json")}: プロジェクト情報を読み取れる非 website のワークスペースパッケージがありません。mise init を先に実行してください。`,
    );
  }

  return {
    ...metadata,
    names,
  };
}

function resolveDefaultScope(names) {
  if (names.length === 0) {
    return "";
  }

  const scopes = new Set();

  for (const name of names) {
    const match = /^(?<scope>@[^/]+)\/.+$/u.exec(name);

    if (match?.groups?.scope === undefined) {
      return "";
    }

    scopes.add(match.groups.scope);
  }

  return scopes.size === 1 ? [...scopes][0] : "";
}

function loadCreateContext() {
  const templateRoot = join(ROOT, TEMPLATE_SOURCE_ROOT);
  const availablePackages = TEMPLATE_PACKAGES.filter((pkg) =>
    existsSync(join(templateRoot, pkg.kind, "package.json")),
  );

  if (!existsSync(templateRoot) || availablePackages.length === 0) {
    throw new ValidationError(
      `${templateRoot}: 利用できるテンプレートがありません。先に mise init を実行してください。`,
    );
  }

  const rootPkgPath = join(ROOT, "package.json");

  if (!existsSync(rootPkgPath)) {
    throw new ValidationError(`${rootPkgPath}: ルートの package.json が見つかりません。`);
  }

  const rootPkg = readJsonFile(rootPkgPath);

  if (!Array.isArray(rootPkg.workspaces)) {
    throw new ValidationError(`${rootPkgPath}: workspaces が配列ではありません。`);
  }

  const existingNames = readWorkspacePackageNames();
  const project = readProjectMetadata(rootPkg.workspaces);

  return {
    owner: ownerFromRepositoryUrl(project.repositoryUrl),
    scope: resolveDefaultScope(project.names),
    homepage: project.homepage,
    existingNames,
    repositoryUrl: project.repositoryUrl,
    workspacePath: findCodeWorkspaceFileName(rootPkg.name),
    availablePackages,
  };
}

export { loadCreateContext, readProjectMetadata, resolveDefaultScope, ownerFromRepositoryUrl };
