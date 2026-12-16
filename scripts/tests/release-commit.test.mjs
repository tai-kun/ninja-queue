import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { commitFilePaths } from "../release/commit.mjs";

void describe("commitFilePaths", () => {
  void test("複数行から固定分と package.json の一覧を作る", () => {
    assert.deepStrictEqual(
      commitFilePaths("packages/client\t@acme/client\t1.2.3\npackages/server\t@acme/server\t1.2.3"),
      [
        "CHANGELOG.md",
        "pnpm-lock.yaml",
        "packages/client/package.json",
        "packages/server/package.json",
      ],
    );
  });

  void test("空行と名前のない行を除く", () => {
    assert.deepStrictEqual(commitFilePaths("\npackages/client\t@acme/client\t1.2.3\n\t\t\n"), [
      "CHANGELOG.md",
      "pnpm-lock.yaml",
      "packages/client/package.json",
    ]);
  });

  void test("空の入力では固定の 2 件だけを返す", () => {
    assert.deepStrictEqual(commitFilePaths(""), ["CHANGELOG.md", "pnpm-lock.yaml"]);
  });
});
