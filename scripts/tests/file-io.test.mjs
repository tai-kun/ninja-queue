import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import { readJsonFile, updateJsonFile } from "../lib/file-io.mjs";
import { ValidationError } from "../lib/validation-error.mjs";

void describe("readJsonFile", () => {
  void test("JSON オブジェクトを読み取る", () => {
    const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
    const path = join(dir, "data.json");
    writeFileSync(path, JSON.stringify({ name: "test" }));
    assert.deepStrictEqual(readJsonFile(path), { name: "test" });
  });

  void test("存在しないファイルを拒否する", () => {
    const path = join(mkdtempSync(join(tmpdir(), "scripts-test-")), "missing.json");
    assert.throws(() => readJsonFile(path), ValidationError);
  });

  void test("不正な JSON を拒否する", () => {
    const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
    const path = join(dir, "data.json");
    writeFileSync(path, "{invalid}");
    assert.throws(() => readJsonFile(path), ValidationError);
  });

  void test("配列を拒否する", () => {
    const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
    const path = join(dir, "data.json");
    writeFileSync(path, JSON.stringify([1, 2]));
    assert.throws(() => readJsonFile(path), ValidationError);
  });
});

void describe("updateJsonFile", () => {
  void test("読み取って更新して書き戻す", () => {
    const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
    const path = join(dir, "data.json");
    writeFileSync(path, JSON.stringify({ name: "before" }));
    updateJsonFile(path, (data) => {
      data.name = "after";
    });
    assert.deepStrictEqual(JSON.parse(readFileSync(path, "utf8")), { name: "after" });
  });

  void test("存在しないファイルでは Error に変換する", () => {
    const path = join(mkdtempSync(join(tmpdir(), "scripts-test-")), "missing.json");
    assert.throws(() => {
      updateJsonFile(path, () => {});
    }, Error);
  });
});
