import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { parseReleaseList } from "../lib/release-list.mjs";

void describe("parseReleaseList", () => {
  void test("タブ区切りの行を配列に変換する", () => {
    assert.deepStrictEqual(parseReleaseList("packages/a\ta\t1.0.0\npackages/b\tb\t2.0.0"), [
      {
        dir: "packages/a",
        name: "a",
        version: "1.0.0",
      },
      {
        dir: "packages/b",
        name: "b",
        version: "2.0.0",
      },
    ]);
  });

  void test("空行を読み飛ばす", () => {
    assert.deepStrictEqual(parseReleaseList("packages/a\ta\t1.0.0\n\npackages/b\tb\t2.0.0\n"), [
      {
        dir: "packages/a",
        name: "a",
        version: "1.0.0",
      },
      {
        dir: "packages/b",
        name: "b",
        version: "2.0.0",
      },
    ]);
  });

  void test("名前のない行を読み飛ばす", () => {
    assert.deepStrictEqual(parseReleaseList("packages/a\t\t1.0.0"), []);
  });

  void test("版のない行は空文字の版になる", () => {
    assert.deepStrictEqual(parseReleaseList("packages/a\tpkg-a"), [
      {
        dir: "packages/a",
        name: "pkg-a",
        version: "",
      },
    ]);
  });
});
