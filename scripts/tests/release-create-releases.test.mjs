import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, describe } from "node:test";

import { ROOT } from "../lib/project-paths.mjs";

void describe("create-releases", () => {
  void test("LIST 未設定でも何も作らず終了する", () => {
    const env = { ...process.env };
    delete env.LIST;
    delete env.RELEASE_COUNT;
    delete env.RELEASE_TAG;
    delete env.RELEASE_VERSION;
    delete env.RUNNER_TEMP;

    const result = spawnSync(process.execPath, ["scripts/release/create-releases.mjs"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
  });
});
