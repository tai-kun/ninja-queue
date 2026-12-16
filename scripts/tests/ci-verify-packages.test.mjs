import assert from "node:assert/strict";
import { test, describe } from "node:test";

import {
  isPrivatePackage,
  selectTargetEntries,
  parseTargetDirectories,
} from "../ci/verify-packages.mjs";

void describe("isPrivatePackage", () => {
  void test("private が true の場合は true を返す", () => {
    assert.strictEqual(isPrivatePackage({ private: true }), true);
  });

  void test("private が false の場合は false を返す", () => {
    assert.strictEqual(isPrivatePackage({ private: false }), false);
  });

  void test("private がなければ false を返す", () => {
    assert.strictEqual(isPrivatePackage({ name: "example" }), false);
  });

  void test("オブジェクトでなければ false を返す", () => {
    assert.strictEqual(isPrivatePackage(null), false);
  });

  void test("配列は false を返す", () => {
    assert.strictEqual(isPrivatePackage([]), false);
  });
});

void describe("parseTargetDirectories", () => {
  void test("CLI 引数も環境変数も未指定なら null を返す", () => {
    assert.strictEqual(parseTargetDirectories(undefined, []), null);
    assert.strictEqual(parseTargetDirectories("", []), null);
  });

  void test("PACKAGE_DIRS の JSON 配列を正規化して返す", () => {
    assert.deepStrictEqual(parseTargetDirectories('["./packages/server/", "packages/client"]'), [
      "packages/server",
      "packages/client",
    ]);
  });

  void test("CLI 引数が指定された場合は環境変数より優先する", () => {
    assert.deepStrictEqual(parseTargetDirectories('["packages/client"]', ["./packages/server/"]), [
      "packages/server",
    ]);
  });

  void test("不正な JSON や非配列は例外を投げる", () => {
    assert.throws(() => parseTargetDirectories("{invalid"), /JSON として解釈できませんでした/u);
    assert.throws(() => parseTargetDirectories('"packages/server"'), /JSON 配列/u);
    assert.throws(() => parseTargetDirectories('[""]'), /JSON 配列/u);
  });
});

void describe("selectTargetEntries", () => {
  const entries = [
    {
      dir: "packages/server",
      data: { name: "server" },
      missing: false,
    },
    {
      dir: "packages/internal",
      data: {
        name: "internal",
        private: true,
      },
      missing: false,
    },
    {
      dir: "packages/client",
      data: { name: "client" },
      missing: false,
    },
  ];

  void test("targetDirectories が null の場合は全非 private パッケージを返す", () => {
    const selected = selectTargetEntries(entries, null);
    assert.deepStrictEqual(
      selected.map((entry) => entry.dir),
      ["packages/server", "packages/client"],
    );
  });

  void test("指定ディレクトリーから重複と private パッケージを除いて返す", () => {
    const selected = selectTargetEntries(entries, [
      "packages/server",
      "packages/internal",
      "packages/server",
    ]);
    assert.deepStrictEqual(
      selected.map((entry) => entry.dir),
      ["packages/server"],
    );
  });

  void test("PACKAGE_DIRS が空配列の場合は空配列を返す", () => {
    assert.deepStrictEqual(parseTargetDirectories("[]"), []);
    assert.deepStrictEqual(selectTargetEntries(entries, []), []);
  });

  void test("未正規化のディレクトリー表記でも重複排除して一致する", () => {
    const selected = selectTargetEntries(entries, ["./packages/server/", "packages/server"]);
    assert.deepStrictEqual(
      selected.map((entry) => entry.dir),
      ["packages/server"],
    );
  });

  void test("存在しないディレクトリーや missing なワークスペースを指定した場合は例外を投げる", () => {
    assert.throws(
      () => selectTargetEntries(entries, ["packages/unknown"]),
      /対象のワークスペースが見つかりません/u,
    );
    assert.throws(
      () =>
        selectTargetEntries(
          [
            ...entries,
            {
              dir: "packages/broken",
              data: null,
              missing: true,
            },
          ],
          ["packages/broken"],
        ),
      /対象のワークスペースが見つかりません/u,
    );
  });
});
