import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, mkdirSync, mkdtempSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import { SKILL_NAME, verifySkillInstall, verifyInstallResult } from "../check-skill-install.mjs";
import { ROOT } from "../lib/project-paths.mjs";

const EXPECTED = {
  mode: "copy",
  path: "/tmp/example/.agents/skills/ninja-queue",
  agent: "universal",
  scope: "project",
  skill: SKILL_NAME,
};

void describe("verifyInstallResult", () => {
  void test("期待するインストール結果を受け付ける", () => {
    const target = { ...EXPECTED };
    const result = {
      failed: [],
      source: { type: "local" },
      skipped: [],
      installed: [target],
    };

    assert.deepStrictEqual(verifyInstallResult(result, EXPECTED), target);
  });

  void test("failed が空でない結果を拒否する", () => {
    const result = {
      failed: [
        {
          code: "item-not-found",
          agent: "universal",
          skill: SKILL_NAME,
          message: "not found",
        },
      ],
      source: { type: "local" },
      skipped: [],
      installed: [],
    };

    assert.throws(() => verifyInstallResult(result, EXPECTED), /インストールに失敗しました/u);
  });

  void test("skipped が空でない結果を拒否する", () => {
    const result = {
      failed: [],
      source: { type: "local" },
      skipped: [
        {
          agent: "universal",
          skill: SKILL_NAME,
          reason: "missing-agent-directory",
        },
      ],
      installed: [],
    };

    assert.throws(() => verifyInstallResult(result, EXPECTED), /スキップされました/u);
  });

  void test("期待するターゲットが欠けた結果を拒否する", () => {
    const result = {
      failed: [],
      source: { type: "local" },
      skipped: [],
      installed: [
        {
          ...EXPECTED,
          path: "/tmp/example/.agents/skills/other",
        },
      ],
    };

    assert.throws(() => verifyInstallResult(result, EXPECTED), /期待するインストール先/u);
  });

  void test("ソース種別が local でない結果を拒否する", () => {
    const result = {
      failed: [],
      source: { type: "github" },
      skipped: [],
      installed: [{ ...EXPECTED }],
    };

    assert.throws(() => verifyInstallResult(result, EXPECTED), /local ではありません/u);
  });
});

void describe("verifySkillInstall", () => {
  void test("実際のリポジトリーのスキルを一時ディレクトリーへインストールできる", async () => {
    const { skill, result } = await verifySkillInstall();

    assert.strictEqual(result.source.type, "local");
    assert.strictEqual(skill.name, SKILL_NAME);
    assert.match(skill.description, /ninja-queue/u);
  });

  void test("カスタム root のスキルを一時ディレクトリーへインストールできる", async () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), "check-skill-install-fixture-"));

    try {
      const skillDir = join(fixtureRoot, "skills", SKILL_NAME);

      mkdirSync(skillDir, { recursive: true });
      copyFileSync(join(ROOT, "skills", SKILL_NAME, "SKILL.md"), join(skillDir, "SKILL.md"));

      const { result } = await verifySkillInstall({ root: fixtureRoot });

      assert.strictEqual(result.installed.length, 1);
    } finally {
      rmSync(fixtureRoot, {
        force: true,
        recursive: true,
      });
    }
  });

  void test("ソースの SKILL.md がない root を分かりやすく拒否する", async () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), "check-skill-install-fixture-"));

    try {
      mkdirSync(join(fixtureRoot, "skills", SKILL_NAME), { recursive: true });

      await assert.rejects(
        () => verifySkillInstall({ root: fixtureRoot }),
        /SKILL\.md が見つかりません/u,
      );
    } finally {
      rmSync(fixtureRoot, {
        force: true,
        recursive: true,
      });
    }
  });
});

void describe("check-skill-install CLI", () => {
  void test("--help が使い方を示して終了コード 0 で終わる", () => {
    const result = spawnSync(process.execPath, ["scripts/check-skill-install.mjs", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });

  void test("不明な引数はエラーで終了する", () => {
    const result = spawnSync(process.execPath, ["scripts/check-skill-install.mjs", "--unknown"], {
      cwd: ROOT,
      encoding: "utf8",
    });

    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /不明な引数/u);
  });
});
