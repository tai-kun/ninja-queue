import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, describe } from "node:test";

import { ROOT } from "../lib/project-paths.mjs";

void describe("scripts CLI", () => {
  void test("sort-workspaces --help が使い方を示す", () => {
    const result = spawnSync(process.execPath, ["scripts/sort-workspaces.mjs", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });

  void test("check-workspaces が一貫した定義を通す", () => {
    const result = spawnSync(process.execPath, ["scripts/check-workspaces.mjs"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /一貫/u);
  });

  void test("build-workspace-dependencies --help が使い方を示す", () => {
    const result = spawnSync(
      process.execPath,
      ["scripts/build-workspace-dependencies.mjs", "--help"],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });
});
