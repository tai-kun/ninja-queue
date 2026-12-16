import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { tagPackageName, changelogHeading } from "../release/make-changelog-entry.mjs";

void describe("changelogHeading", () => {
  void test("複数件ではバージョンを見出しにする", () => {
    assert.strictEqual(changelogHeading(2, "1.2.3", "foo@1.2.3"), "v1.2.3");
  });

  void test("単件ではタグを見出しにする", () => {
    assert.strictEqual(changelogHeading(1, "1.2.3", "foo@1.2.3"), "foo@1.2.3");
  });
});

void describe("tagPackageName", () => {
  void test("末尾のバージョンを取り除く", () => {
    assert.strictEqual(tagPackageName("foo@1.2.3"), "foo");
  });

  void test("スコープ付きの名前を保つ", () => {
    assert.strictEqual(tagPackageName("@scope/pkg@1.0.0"), "@scope/pkg");
  });

  void test("区切りなしはそのまま返す", () => {
    assert.strictEqual(tagPackageName("v1.0.0"), "v1.0.0");
  });
});
