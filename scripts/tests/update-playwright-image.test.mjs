import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import {
  parseArgs,
  playwrightImageRef,
  updateWorkflowImage,
  readCatalogPlaywrightVersion,
} from "../update-playwright-image.mjs";

void describe("parseArgs", () => {
  void test("既定では検証のみを行う", () => {
    assert.deepStrictEqual(parseArgs([]), { fix: false });
  });

  void test("--fix を受け付ける", () => {
    assert.deepStrictEqual(parseArgs(["--fix"]), { fix: true });
  });

  void test("不明な引数を拒否する", () => {
    assert.throws(() => parseArgs(["--unknown"]));
  });
});

void describe("playwrightImageRef", () => {
  void test("版から noble イメージの参照を作る", () => {
    assert.strictEqual(playwrightImageRef("1.64.1"), "mcr.microsoft.com/playwright:v1.64.1-noble");
  });
});

void describe("updateWorkflowImage", () => {
  void test("古いタグを置換する", () => {
    const { content, replaced } = updateWorkflowImage(
      "image: mcr.microsoft.com/playwright:v1.63.0-noble\n",
      "1.64.1",
    );
    assert.strictEqual(content, "image: mcr.microsoft.com/playwright:v1.64.1-noble\n");
    assert.strictEqual(replaced, 1);
  });

  void test("対象なしでは何もしない", () => {
    const { content, replaced } = updateWorkflowImage("image: ubuntu-latest\n", "1.64.1");
    assert.strictEqual(content, "image: ubuntu-latest\n");
    assert.strictEqual(replaced, 0);
  });

  void test("同じタグでは何もしない", () => {
    const { content, replaced } = updateWorkflowImage(
      "image: mcr.microsoft.com/playwright:v1.64.1-noble\n",
      "1.64.1",
    );
    assert.strictEqual(content, "image: mcr.microsoft.com/playwright:v1.64.1-noble\n");
    assert.strictEqual(replaced, 0);
  });

  void test("複数件を置換する", () => {
    const { replaced } = updateWorkflowImage(
      "a: mcr.microsoft.com/playwright:v1.0.0-noble\nb: mcr.microsoft.com/playwright:v1.0.0-noble\n",
      "1.64.1",
    );
    assert.strictEqual(replaced, 2);
  });
});

void describe("readCatalogPlaywrightVersion", () => {
  void test("catalog から版を読み取る", () => {
    const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
    writeFileSync(join(dir, "pnpm-workspace.yaml"), "catalog:\n  playwright: 1.64.1\n");
    assert.strictEqual(readCatalogPlaywrightVersion(dir), "1.64.1");
  });

  void test("版なしでは例外を投げる", () => {
    const dir = mkdtempSync(join(tmpdir(), "scripts-test-"));
    writeFileSync(join(dir, "pnpm-workspace.yaml"), "catalog:\n  vitest: 1.0.0\n");
    assert.throws(() => readCatalogPlaywrightVersion(dir));
  });
});
