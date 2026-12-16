import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { needsPlaywright, parseTimeoutMinutes } from "../ci/install-playwright.mjs";

void describe("needsPlaywright", () => {
  void test("dependencies の playwright を検出する", () => {
    assert.strictEqual(needsPlaywright({ dependencies: { playwright: "^1.0.0" } }), true);
  });

  void test("devDependencies の @playwright/test を検出する", () => {
    assert.strictEqual(
      needsPlaywright({ devDependencies: { "@playwright/test": "^1.0.0" } }),
      true,
    );
  });

  void test("無関係な依存だけでは false を返す", () => {
    assert.strictEqual(needsPlaywright({ dependencies: { react: "^19.0.0" } }), false);
  });

  void test("依存項目がなければ false を返す", () => {
    assert.strictEqual(needsPlaywright({}), false);
  });

  void test("オブジェクトでなければ false を返す", () => {
    assert.strictEqual(needsPlaywright(null), false);
  });
});

void describe("parseTimeoutMinutes", () => {
  void test("未設定時は既定値の 4 分を返す", () => {
    assert.strictEqual(parseTimeoutMinutes(undefined), 4);
  });

  void test("空文字列は既定値の 4 分を返す", () => {
    assert.strictEqual(parseTimeoutMinutes(""), 4);
  });

  void test("指定した分数をそのまま返す", () => {
    assert.strictEqual(parseTimeoutMinutes("9"), 9);
  });

  void test("数値でない値は拒否する", () => {
    assert.throws(() => {
      parseTimeoutMinutes("abc");
    }, Error);
  });

  void test("0 以下は拒否する", () => {
    assert.throws(() => {
      parseTimeoutMinutes("0");
    }, Error);
  });
});
