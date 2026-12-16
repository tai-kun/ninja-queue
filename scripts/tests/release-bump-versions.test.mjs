import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, describe } from "node:test";

import { ROOT } from "../lib/project-paths.mjs";

void describe("bump-versions", () => {
  void test("LIST 未設定で非0終了する", () => {
    const env = { ...process.env };
    delete env.LIST;

    const result = spawnSync(process.execPath, ["scripts/release/bump-versions.mjs"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.notStrictEqual(result.status, 0);
    assert.match(result.stderr, /LIST/u);
  });
});
