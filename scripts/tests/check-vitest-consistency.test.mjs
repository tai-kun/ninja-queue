import assert from "node:assert/strict";
import { test, describe } from "node:test";

import {
  parseArgs,
  alignCatalogContent,
  findVersionMismatches,
  readBundledVitestVersion,
} from "../check-vitest-consistency.mjs";

void describe("readBundledVitestVersion", () => {
  void test("依存関係の版を返す", () => {
    assert.strictEqual(readBundledVitestVersion({ dependencies: { vitest: "5.1.0" } }), "5.1.0");
  });

  void test("等号付きの版を正規化する", () => {
    assert.strictEqual(readBundledVitestVersion({ dependencies: { vitest: "=5.1.0" } }), "5.1.0");
  });

  void test("vitest への依存がなければ undefined を返す", () => {
    assert.strictEqual(readBundledVitestVersion({ dependencies: {} }), undefined);
  });

  void test("範囲指定など解釈できない版は無視する", () => {
    assert.strictEqual(readBundledVitestVersion({ dependencies: { vitest: "^5.1.0" } }), undefined);
  });
});

void describe("findVersionMismatches", () => {
  void test("一致していれば空配列を返す", () => {
    const catalog = new Map([
      ["@vitest/coverage-v8", "5.1.0"],
      ["@vitest/browser-playwright", "5.1.0"],
    ]);
    assert.deepStrictEqual(findVersionMismatches(catalog, "5.1.0"), []);
  });

  void test("一致しない @vitest/* を名前順で返す", () => {
    const catalog = new Map([
      ["@vitest/coverage-v8", "5.1.1"],
      ["@vitest/browser-playwright", "5.1.1"],
      ["react", "19.3.1"],
    ]);
    assert.deepStrictEqual(findVersionMismatches(catalog, "5.1.0"), [
      {
        name: "@vitest/browser-playwright",
        version: "5.1.1",
        expected: "5.1.0",
      },
      {
        name: "@vitest/coverage-v8",
        version: "5.1.1",
        expected: "5.1.0",
      },
    ]);
  });

  void test("@vitest/ 以外の依存は対象外とする", () => {
    const catalog = new Map([
      ["vite-plus", "1.7.0"],
      ["vitest", "5.1.1"],
      ["@vitest/ui", "5.1.1"],
    ]);
    assert.deepStrictEqual(findVersionMismatches(catalog, "5.1.0"), [
      {
        name: "@vitest/ui",
        version: "5.1.1",
        expected: "5.1.0",
      },
    ]);
  });
});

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

void describe("alignCatalogContent", () => {
  void test("対象の版だけを置換し、他の行とコメントを保つ", () => {
    const content = [
      "catalog:",
      '  "@vitest/browser-playwright": 5.1.1',
      "  # 版を揃える",
      '  "@vitest/coverage-v8": 5.1.1 # プロバイダー',
      "  playwright: 1.65.1",
      "overrides:",
      '  "@vitest/coverage-istanbul": 5.1.1',
    ].join("\n");
    const catalog = new Map([
      ["@vitest/browser-playwright", "5.1.1"],
      ["@vitest/coverage-v8", "5.1.1"],
    ]);
    const { content: aligned, replaced } = alignCatalogContent(content, catalog, "5.1.0");
    assert.strictEqual(replaced, 2);
    assert.strictEqual(
      aligned,
      [
        "catalog:",
        '  "@vitest/browser-playwright": 5.1.0',
        "  # 版を揃える",
        '  "@vitest/coverage-v8": 5.1.0 # プロバイダー',
        "  playwright: 1.65.1",
        "overrides:",
        '  "@vitest/coverage-istanbul": 5.1.1',
      ].join("\n"),
    );
  });

  void test("一致していれば何もしない", () => {
    const content = 'catalog:\n  "@vitest/coverage-v8": 5.1.0\n';
    const { content: aligned, replaced } = alignCatalogContent(
      content,
      new Map([["@vitest/coverage-v8", "5.1.0"]]),
      "5.1.0",
    );
    assert.strictEqual(replaced, 0);
    assert.strictEqual(aligned, content);
  });
});
