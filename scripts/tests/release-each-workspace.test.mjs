import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { hasTask, hasBuildScript, shouldInstallPlaywright } from "../release/each-workspace.mjs";

void describe("hasTask", () => {
  void test("一致するタスク名で true を返す", () => {
    assert.strictEqual(hasTask(JSON.stringify([{ name: "test:check" }]), "test:check"), true);
  });

  void test("含まれないタスク名で false を返す", () => {
    assert.strictEqual(hasTask(JSON.stringify([{ name: "test" }]), "test:check"), false);
  });

  void test("不正な JSON で false を返す", () => {
    assert.strictEqual(hasTask("not json", "test:check"), false);
  });

  void test("空配列で false を返す", () => {
    assert.strictEqual(hasTask("[]", "test:check"), false);
  });

  void test("配列でない JSON で false を返す", () => {
    assert.strictEqual(hasTask(JSON.stringify({ name: "test:check" }), "test:check"), false);
  });
});

void describe("hasBuildScript", () => {
  void test("build スクリプトがある場合に true を返す", () => {
    assert.strictEqual(hasBuildScript({ scripts: { build: "vp pack" } }), true);
  });

  void test("build スクリプトがない場合に false を返す", () => {
    assert.strictEqual(hasBuildScript({ scripts: { test: "vp test" } }), false);
  });

  void test("scripts がない場合に false を返す", () => {
    assert.strictEqual(hasBuildScript({}), false);
  });

  void test("オブジェクトでない場合に false を返す", () => {
    assert.strictEqual(hasBuildScript(null), false);
  });
});

void describe("shouldInstallPlaywright", () => {
  void test("依存あり・パス未設定で true を返す", () => {
    assert.strictEqual(
      shouldInstallPlaywright({ dependencies: { playwright: "catalog:" } }, undefined),
      true,
    );
  });

  void test("依存あり・パス設定済みで false を返す", () => {
    assert.strictEqual(
      shouldInstallPlaywright({ dependencies: { playwright: "catalog:" } }, "/ms-playwright"),
      false,
    );
  });

  void test("依存あり・空文字で true を返す", () => {
    assert.strictEqual(
      shouldInstallPlaywright({ dependencies: { playwright: "catalog:" } }, ""),
      true,
    );
  });

  void test("依存なしで false を返す", () => {
    assert.strictEqual(shouldInstallPlaywright({ dependencies: {} }, undefined), false);
  });
});
