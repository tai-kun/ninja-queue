import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, mkdirSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import { checkSkills, findSkillDirectories } from "../check-skills.mjs";
import { ROOT } from "../lib/project-paths.mjs";

const VALID_SKILL = `---
name: valid-skill
description: A valid test skill
---

# Valid Skill
`;

const INVALID_SKILL = "frontmatter のないスキル\n";

function detectCliSkipReason() {
  try {
    import.meta.resolve("skills/bin/cli.mjs");

    return false;
  } catch {
    if (existsSync(join(ROOT, "node_modules"))) {
      return false;
    }

    return "依存パッケージが未インストールのため実行しません";
  }
}

const cliSkipReason = detectCliSkipReason();

function withTempRoot(setup, run) {
  const root = mkdtempSync(join(tmpdir(), "check-skills-test-"));

  try {
    setup(root);

    return run(root);
  } finally {
    rmSync(root, {
      force: true,
      recursive: true,
    });
  }
}

function writeSkill(root, name, content) {
  const dir = join(root, "skills", name);

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
}

void describe("findSkillDirectories", () => {
  void test("skills ディレクトリがなければ空配列を返す", () => {
    withTempRoot(
      () => {},
      (root) => {
        assert.deepStrictEqual(findSkillDirectories(root), []);
      },
    );
  });

  void test("SKILL.md を持つディレクトリのみ名前順で抽出する", () => {
    withTempRoot(
      (root) => {
        writeSkill(root, "zeta", VALID_SKILL);
        writeSkill(root, "alpha", VALID_SKILL);
        writeSkill(root, ".hidden", VALID_SKILL);
        mkdirSync(join(root, "skills", "empty-dir"), { recursive: true });
        mkdirSync(join(root, "skills", "dir-skill", "SKILL.md"), { recursive: true });
        writeFileSync(join(root, "skills", "not-a-dir"), "file\n");
      },
      (root) => {
        assert.deepStrictEqual(findSkillDirectories(root), ["alpha", "zeta"]);
      },
    );
  });
});

void describe("checkSkills", () => {
  void test("有効なスキルはインストール検証に成功する", { skip: cliSkipReason }, () => {
    // 準備
    const root = mkdtempSync(join(tmpdir(), "check-skills-test-"));

    try {
      writeSkill(root, "valid-skill", VALID_SKILL);

      // 実行
      const result = checkSkills(root);

      // 検証
      assert.deepStrictEqual(result, ["valid-skill"]);
    } finally {
      rmSync(root, {
        force: true,
        recursive: true,
      });
    }
  });

  void test("不正なスキルはスキル名を含む例外を投げる", { skip: cliSkipReason }, () => {
    // 準備
    const root = mkdtempSync(join(tmpdir(), "check-skills-test-"));

    try {
      writeSkill(root, "broken-skill", INVALID_SKILL);

      // 実行と検証
      assert.throws(
        () => checkSkills(root),
        (error) =>
          error instanceof Error &&
          error.message.includes("broken-skill") &&
          error.message.includes("インストールに失敗しました"),
      );
    } finally {
      rmSync(root, {
        force: true,
        recursive: true,
      });
    }
  });

  void test(
    "有効と不正が混在すると全体が失敗し不正スキルを報告する",
    { skip: cliSkipReason },
    () => {
      // 準備
      const root = mkdtempSync(join(tmpdir(), "check-skills-test-"));

      try {
        writeSkill(root, "valid-skill", VALID_SKILL);
        writeSkill(root, "broken-skill", INVALID_SKILL);

        // 実行と検証
        assert.throws(
          () => checkSkills(root),
          (error) =>
            error instanceof Error &&
            error.message.includes("broken-skill") &&
            error.message.includes("インストールに失敗しました"),
        );
      } finally {
        rmSync(root, {
          force: true,
          recursive: true,
        });
      }
    },
  );

  void test("対象のスキルがなければ空配列を返す", () => {
    withTempRoot(
      () => {},
      (root) => {
        assert.deepStrictEqual(checkSkills(root), []);
      },
    );
  });
});

void describe("check-skills CLI", () => {
  void test("--help が使い方を示して終了コード 0 で終わる", () => {
    const result = spawnSync(process.execPath, ["scripts/check-skills.mjs", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });
});
