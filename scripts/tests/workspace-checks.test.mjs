import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { sameStringSet, parsePnpmWorkspacePackages } from "../lib/workspace-checks.mjs";

void describe("sameStringSet", () => {
  void test("順序違いの同一集合を true とする", () => {
    assert.strictEqual(sameStringSet(["a", "b"], ["b", "a"]), true);
  });

  void test("長さ違いを false とする", () => {
    assert.strictEqual(sameStringSet(["a"], ["a", "b"]), false);
  });

  void test("内容違いを false とする", () => {
    assert.strictEqual(sameStringSet(["a", "b"], ["a", "c"]), false);
  });
});

void describe("parsePnpmWorkspacePackages", () => {
  void test("1行形式を解析する", () => {
    assert.deepStrictEqual(parsePnpmWorkspacePackages('packages: ["packages/a", "website"]'), [
      "packages/a",
      "website",
    ]);
  });

  void test("複数行形式を解析する", () => {
    const content = "packages:\n  [\n    'packages/a',\n    'website',\n  ]";
    assert.deepStrictEqual(parsePnpmWorkspacePackages(content), ["packages/a", "website"]);
  });

  void test("BOM 付きを解析する", () => {
    assert.deepStrictEqual(parsePnpmWorkspacePackages('\uFEFFpackages: ["a"]'), ["a"]);
  });

  void test("形式違いでは空配列を返す", () => {
    assert.deepStrictEqual(parsePnpmWorkspacePackages("catalog: {}"), []);
  });
});
