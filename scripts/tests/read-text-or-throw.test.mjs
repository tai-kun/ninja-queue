import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import { readTextOrThrow } from "../lib/read-text-or-throw.mjs";
import { ValidationError } from "../lib/validation-error.mjs";

void describe("readTextOrThrow", () => {
  void test("ファイルの内容を読み取る", () => {
    const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
    const path = join(dir, "data.txt");

    writeFileSync(path, "hello");

    assert.strictEqual(readTextOrThrow(path), "hello");
  });

  void test("存在しないファイルを指定したエラークラスで拒否する", () => {
    const path = join(mkdtempSync(join(tmpdir(), "scripts-test-")), "missing.txt");

    assert.throws(
      () => readTextOrThrow(path, ValidationError),
      (error) => error instanceof ValidationError && error.message.includes(path),
    );
  });
});
