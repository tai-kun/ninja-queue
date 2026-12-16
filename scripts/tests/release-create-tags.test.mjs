import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, describe } from "node:test";

import { ROOT } from "../lib/project-paths.mjs";

void describe("create-tags", () => {
  void test("LIST 未設定でも作成するタグがない旨で終了する", () => {
    const env = { ...process.env };
    delete env.LIST;
    delete env.RELEASE_COUNT;
    delete env.RELEASE_TAG;

    const result = spawnSync(process.execPath, ["scripts/release/create-tags.mjs"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /作成するタグがありません/u);
  });
});
