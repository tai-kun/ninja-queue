import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, describe } from "node:test";

import { findLicenseViolations, isAllowedLicenseExpression } from "../check-licenses.mjs";
import { ROOT } from "../lib/project-paths.mjs";

void describe("isAllowedLicenseExpression", () => {
  void test("許可リストの単一ライセンスを受け付ける", () => {
    assert.strictEqual(isAllowedLicenseExpression("MIT"), true);
    assert.strictEqual(isAllowedLicenseExpression("Apache-2.0"), true);
    assert.strictEqual(isAllowedLicenseExpression("MPL-2.0"), true);
  });

  void test("OR 式はいずれかが許可リストにあれば受け付ける", () => {
    assert.strictEqual(isAllowedLicenseExpression("(MIT OR GPL-3.0-only)"), true);
    assert.strictEqual(isAllowedLicenseExpression("(GPL-3.0-only OR AGPL-3.0-only)"), false);
  });

  void test("AND 式はすべて許可リストにある場合のみ受け付ける", () => {
    assert.strictEqual(isAllowedLicenseExpression("(MIT AND BSD-3-Clause)"), true);
    assert.strictEqual(isAllowedLicenseExpression("(MIT AND GPL-3.0-only)"), false);
  });

  void test("WITH 例外句のベースライセンスを判定する", () => {
    assert.strictEqual(isAllowedLicenseExpression("Apache-2.0 WITH LLVM-exception"), true);
    assert.strictEqual(
      isAllowedLicenseExpression("GPL-2.0-only WITH Classpath-exception-2.0"),
      false,
    );
  });

  void test("Unknown や空文字・非文字列を拒否する", () => {
    assert.strictEqual(isAllowedLicenseExpression("Unknown"), false);
    assert.strictEqual(isAllowedLicenseExpression(""), false);
    assert.strictEqual(isAllowedLicenseExpression(null), false);
  });
});

void describe("findLicenseViolations", () => {
  void test("許可リスト外のパッケージのみ抽出して名前順で返す", () => {
    const violations = findLicenseViolations({
      MIT: [
        {
          name: "ok-pkg",
          versions: ["1.0.0"],
        },
      ],
      "GPL-3.0-only": [
        {
          name: "z-pkg",
          versions: ["2.0.0"],
        },
        {
          name: "a-pkg",
          versions: ["1.2.3"],
        },
      ],
    });

    assert.deepStrictEqual(violations, [
      {
        name: "a-pkg",
        license: "GPL-3.0-only",
        versions: ["1.2.3"],
      },
      {
        name: "z-pkg",
        license: "GPL-3.0-only",
        versions: ["2.0.0"],
      },
    ]);
  });
});

void describe("check-licenses CLI", () => {
  void test("--help が使い方を示して終了コード 0 で終わる", () => {
    const result = spawnSync(process.execPath, ["scripts/check-licenses.mjs", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });
});
