import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { ValidationError } from "../lib/validation-error.mjs";

void describe("ValidationError", () => {
  void test("Error を継承する", () => {
    const error = new ValidationError("検証に失敗しました。");
    assert.ok(error instanceof Error);
    assert.strictEqual(error.message, "検証に失敗しました。");
  });
});
