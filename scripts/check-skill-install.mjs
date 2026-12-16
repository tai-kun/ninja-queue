#!/usr/bin/env node

import { rmSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listSkills, installSkills } from "skills";

import { isMainModule } from "./lib/main-module.mjs";
import { ROOT } from "./lib/project-paths.mjs";

const SKILL_NAME = "ninja-queue";
const AGENT = "universal";
const SCOPE = "project";
const MODE = "copy";

function printHelp() {
  console.log(`使い方: node scripts/check-skill-install.mjs

skills パッケージを使って skills/${SKILL_NAME}/SKILL.md を一時ディレクトリーへインストールし、
配置と一覧取得を検証します。`);
}

function formatSkillError(error) {
  if (error instanceof Error) {
    const code = typeof error.code === "string" ? `${error.code}: ` : "";

    return `${code}${error.message}`;
  }

  return String(error);
}

function verifyInstallResult(result, expected) {
  if (result?.source?.type !== "local") {
    throw new Error(
      `スキルのソース種別が local ではありません（現在: ${String(result?.source?.type)}）。`,
    );
  }

  const failed = Array.isArray(result.failed) ? result.failed : [];

  if (failed.length > 0) {
    const details = failed
      .map((failure) => `${failure.skill}/${failure.agent}: ${failure.code}: ${failure.message}`)
      .join(", ");

    throw new Error(`スキルのインストールに失敗しました: ${details}`);
  }

  const skipped = Array.isArray(result.skipped) ? result.skipped : [];

  if (skipped.length > 0) {
    const details = skipped
      .map((entry) => `${entry.skill}/${entry.agent}: ${entry.reason}`)
      .join(", ");

    throw new Error(`スキルのインストールがスキップされました: ${details}`);
  }

  const installed = Array.isArray(result.installed) ? result.installed : [];
  const target = installed.find(
    (item) =>
      item?.skill === expected.skill &&
      item?.agent === expected.agent &&
      item?.scope === expected.scope &&
      item?.mode === expected.mode &&
      item?.path === expected.path,
  );

  if (target === undefined) {
    throw new Error(
      `期待するインストール先が結果に含まれていません（期待: ${expected.skill}/${expected.agent}/${expected.scope}/${expected.mode} -> ${expected.path}）。`,
    );
  }

  return target;
}

async function verifySkillInstall({ root = ROOT } = {}) {
  const skillsDir = join(root, "skills");
  const sourceSkillFile = join(skillsDir, SKILL_NAME, "SKILL.md");

  if (!existsSync(sourceSkillFile)) {
    throw new Error(`${sourceSkillFile}: ソースの SKILL.md が見つかりません。`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), `${SKILL_NAME}-skill-`));

  try {
    const expectedPath = join(tempDir, ".agents", "skills", SKILL_NAME);
    let result;

    try {
      result = await installSkills(skillsDir, {
        cwd: tempDir,
        mode: MODE,
        agents: [AGENT],
        skills: [SKILL_NAME],
        lockfile: false,
        symlinks: "reject",
        telemetry: false,
        duplicates: "error",
      });
    } catch (error) {
      throw new Error(
        `skills パッケージでスキル ${SKILL_NAME} をインストールできませんでした: ${formatSkillError(error)}`,
        { cause: error },
      );
    }

    const target = verifyInstallResult(result, {
      mode: MODE,
      path: expectedPath,
      agent: AGENT,
      scope: SCOPE,
      skill: SKILL_NAME,
    });
    const installedSkillFile = join(target.path, "SKILL.md");

    if (!existsSync(installedSkillFile)) {
      throw new Error(`${installedSkillFile}: インストールされた SKILL.md が見つかりません。`);
    }

    const sourceContent = readFileSync(sourceSkillFile, "utf8");
    const installedContent = readFileSync(installedSkillFile, "utf8");

    if (installedContent !== sourceContent) {
      throw new Error(
        `${installedSkillFile}: インストールされた SKILL.md がソースと一致しません。`,
      );
    }

    const lockfilePath = join(tempDir, "skills-lock.json");

    if (existsSync(lockfilePath)) {
      throw new Error(
        `${lockfilePath}: lockfile: false の指定に反して skills-lock.json が作成されました。`,
      );
    }

    let listResult;

    try {
      listResult = await listSkills({
        cwd: tempDir,
        scope: SCOPE,
      });
    } catch (error) {
      throw new Error(
        `skills パッケージでスキル一覧を取得できませんでした: ${formatSkillError(error)}`,
        { cause: error },
      );
    }

    const listedSkill = (listResult.skills ?? []).find((skill) => skill.name === SKILL_NAME);

    if (listedSkill === undefined) {
      throw new Error(`スキル一覧に ${SKILL_NAME} が含まれていません。`);
    }

    if (listedSkill.scope !== SCOPE) {
      throw new Error(
        `スキル一覧のスコープが ${SCOPE} ではありません（現在: ${String(listedSkill.scope)}）。`,
      );
    }

    if (typeof listedSkill.description !== "string" || listedSkill.description.trim() === "") {
      throw new Error(`スキル一覧の ${SKILL_NAME} に description がありません。`);
    }

    if (listedSkill.path !== expectedPath) {
      throw new Error(
        `スキル一覧のパスがインストール先と一致しません（期待: ${expectedPath}, 現在: ${listedSkill.path}）。`,
      );
    }

    return {
      skill: listedSkill,
      result,
    };
  } finally {
    rmSync(tempDir, {
      force: true,
      recursive: true,
    });
  }
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
    printHelp();

    return;
  }

  if (args.length > 0) {
    printHelp();
    throw new Error(`不明な引数です: ${args.join(" ")}`);
  }

  await verifySkillInstall();
  console.log(`スキル ${SKILL_NAME} を skills パッケージでインストールできました。`);
}

if (isMainModule(import.meta.filename)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

export { SKILL_NAME, verifySkillInstall, verifyInstallResult };
