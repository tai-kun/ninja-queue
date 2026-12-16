import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, describe } from "node:test";

import { ROOT } from "../lib/project-paths.mjs";

void describe("build-dependencies", () => {
  void test("引数なしでは非 0 で終了する", () => {
    const result = spawnSync(process.execPath, ["scripts/ci/build-dependencies.mjs"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.notStrictEqual(result.status, 0);
  });

  void test("--help では使い方を示して 0 で終了する", () => {
    const result = spawnSync(process.execPath, ["scripts/ci/build-dependencies.mjs", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });
});
