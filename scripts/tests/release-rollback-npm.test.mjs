import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import { ROOT } from "../lib/project-paths.mjs";

void describe("rollback-npm", () => {
  void test("公開記録がない場合に取り消しをスキップする", () => {
    const dir = mkdtempSync(join(tmpdir(), "rollback-npm-missing-"));
    const env = { ...process.env };
    env.RUNNER_TEMP = dir;

    const result = spawnSync(process.execPath, ["scripts/release/rollback-npm.mjs"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /この実行で公開したパッケージはないため取り消しをスキップします/u);
  });

  void test("空ファイルの場合に取り消しをスキップする", () => {
    const dir = mkdtempSync(join(tmpdir(), "rollback-npm-empty-"));
    writeFileSync(join(dir, "released-npm.txt"), "");

    const env = { ...process.env };
    env.RUNNER_TEMP = dir;

    const result = spawnSync(process.execPath, ["scripts/release/rollback-npm.mjs"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /この実行で公開したパッケージはないため取り消しをスキップします/u);
  });
});
