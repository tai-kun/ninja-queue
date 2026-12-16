import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { isJsonObject, isPrivatePackage } from "../lib/package-data.mjs";

void describe("isJsonObject", () => {
  void test("オブジェクトを true とする", () => {
    assert.strictEqual(isJsonObject({ name: "example" }), true);
  });

  void test("null・配列・プリミティブを false とする", () => {
    assert.strictEqual(isJsonObject(null), false);
    assert.strictEqual(isJsonObject([]), false);
    assert.strictEqual(isJsonObject("example"), false);
  });
});

void describe("isPrivatePackage", () => {
  void test("private が true の場合は true を返す", () => {
    assert.strictEqual(isPrivatePackage({ private: true }), true);
  });

  void test("private が false の場合は false を返す", () => {
    assert.strictEqual(isPrivatePackage({ private: false }), false);
  });

  void test("private がなければ false を返す", () => {
    assert.strictEqual(isPrivatePackage({ name: "example" }), false);
  });

  void test("オブジェクトでなければ false を返す", () => {
    assert.strictEqual(isPrivatePackage(null), false);
  });

  void test("配列は false を返す", () => {
    assert.strictEqual(isPrivatePackage([]), false);
  });
});
