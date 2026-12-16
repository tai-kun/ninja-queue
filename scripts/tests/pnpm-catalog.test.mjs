import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { parseCatalog } from "../lib/pnpm-catalog.mjs";

void describe("parseCatalog", () => {
  void test("名前と版を取り出す", () => {
    const catalog = parseCatalog(
      'catalog:\n  "@vitest/coverage-v8": 5.1.0\n  playwright: 1.65.1\n',
    );
    assert.deepStrictEqual(
      [...catalog],
      [
        ["@vitest/coverage-v8", "5.1.0"],
        ["playwright", "1.65.1"],
      ],
    );
  });

  void test("引用符と行末コメントを外す", () => {
    const catalog = parseCatalog("catalog:\n  'playwright': 1.65.1 # 固定\n");
    assert.deepStrictEqual([...catalog], [["playwright", "1.65.1"]]);
  });

  void test("catalog の後のトップレベルキーで止まる", () => {
    const catalog = parseCatalog(
      "catalog:\n  playwright: 1.65.1\noverrides:\n  dompurify: 3.4.17\n",
    );
    assert.deepStrictEqual([...catalog], [["playwright", "1.65.1"]]);
  });

  void test("catalog がなければ空", () => {
    assert.deepStrictEqual([...parseCatalog("packages: []\n")], []);
  });

  void test("catalog より前の同じ形の行を拾わない", () => {
    const catalog = parseCatalog("trustPolicy: no-downgrade\ncatalog:\n  playwright: 1.65.1\n");
    assert.deepStrictEqual([...catalog], [["playwright", "1.65.1"]]);
  });
});
