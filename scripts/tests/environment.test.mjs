import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { requiredEnv, releaseCount } from "../lib/environment.mjs";

function withEnv(name, value, run) {
  const saved = process.env[name];

  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }

  try {
    run();
  } finally {
    if (saved === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = saved;
    }
  }
}

void describe("requiredEnv", () => {
  void test("設定済みの値を返す", () => {
    withEnv("SCRIPTS_TEST_REQUIRED", "value", () => {
      assert.strictEqual(requiredEnv("SCRIPTS_TEST_REQUIRED"), "value");
    });
  });

  void test("未設定を拒否する", () => {
    withEnv("SCRIPTS_TEST_REQUIRED", undefined, () => {
      assert.throws(() => requiredEnv("SCRIPTS_TEST_REQUIRED"), /SCRIPTS_TEST_REQUIRED/u);
    });
  });

  void test("空文字を拒否する", () => {
    withEnv("SCRIPTS_TEST_REQUIRED", "", () => {
      assert.throws(() => requiredEnv("SCRIPTS_TEST_REQUIRED"));
    });
  });
});

void describe("releaseCount", () => {
  void test("未設定では 1 を返す", () => {
    withEnv("RELEASE_COUNT", undefined, () => {
      assert.strictEqual(releaseCount(), 1);
    });
  });

  void test("数値をそのまま返す", () => {
    withEnv("RELEASE_COUNT", "3", () => {
      assert.strictEqual(releaseCount(), 3);
    });
  });

  void test("数値でない場合は 1 を返す", () => {
    withEnv("RELEASE_COUNT", "many", () => {
      assert.strictEqual(releaseCount(), 1);
    });
  });
});
