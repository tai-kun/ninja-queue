import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import {
  readWorkspaceEntries,
  listDependencyEntries,
  normalizeWorkspaceDir,
  expandWorkspacePattern,
  internalDependencyNames,
  collectTransitiveDependencies,
} from "../lib/workspace-graph.mjs";

void describe("normalizeWorkspaceDir", () => {
  void test("末尾のスラッシュを取り除く", () => {
    assert.strictEqual(normalizeWorkspaceDir("packages/a/"), "packages/a");
  });

  void test("先頭の ./ を取り除く", () => {
    assert.strictEqual(normalizeWorkspaceDir("./packages/a"), "packages/a");
  });

  void test("バックスラッシュを区切りに直す", () => {
    assert.strictEqual(normalizeWorkspaceDir(String.raw`packages\a`), "packages/a");
  });
});

void describe("listDependencyEntries", () => {
  void test("全依存セクションを出現順に展開する", () => {
    const entries = listDependencyEntries({
      dependencies: { a: "workspace:*" },
      devDependencies: { b: "^1.0.0" },
      peerDependencies: { c: "workspace:*" },
      optionalDependencies: { d: "workspace:*" },
    });
    assert.deepStrictEqual(entries, [
      {
        name: "a",
        spec: "workspace:*",
      },
      {
        name: "b",
        spec: "^1.0.0",
      },
      {
        name: "c",
        spec: "workspace:*",
      },
      {
        name: "d",
        spec: "workspace:*",
      },
    ]);
  });

  void test("同じ名前を複数セクションから重複して返す", () => {
    const entries = listDependencyEntries({
      dependencies: { a: "workspace:*" },
      devDependencies: { a: "^1.0.0" },
    });
    assert.deepStrictEqual(entries, [
      {
        name: "a",
        spec: "workspace:*",
      },
      {
        name: "a",
        spec: "^1.0.0",
      },
    ]);
  });

  void test("オブジェクトでなければ空配列を返す", () => {
    assert.deepStrictEqual(listDependencyEntries(null), []);
    assert.deepStrictEqual(listDependencyEntries([]), []);
  });

  void test("不正な依存セクションを無視する", () => {
    assert.deepStrictEqual(listDependencyEntries({ dependencies: [] }), []);
  });
});

void describe("internalDependencyNames", () => {
  void test("内部依存だけを返す", () => {
    const names = internalDependencyNames(
      {
        data: {
          dependencies: {
            beta: "workspace:*",
            react: "^19.0.0",
          },
        },
      },
      new Map([["beta", { dir: "packages/beta" }]]),
    );
    assert.deepStrictEqual(names, ["beta"]);
  });

  void test("依存情報なしでは空配列を返す", () => {
    assert.deepStrictEqual(internalDependencyNames({}, new Map()), []);
  });
});

void describe("collectTransitiveDependencies", () => {
  void test("依存先が先になる順序で返す", () => {
    const entries = [
      {
        dir: "packages/a",
        data: { dependencies: { b: "workspace:*" } },
        name: "a",
        missing: false,
      },
      {
        dir: "packages/b",
        data: { dependencies: { c: "workspace:*" } },
        name: "b",
        missing: false,
      },
      {
        dir: "packages/c",
        data: {},
        name: "c",
        missing: false,
      },
    ];
    const dependencies = collectTransitiveDependencies(entries, "packages/a");
    assert.deepStrictEqual(
      dependencies.map((entry) => entry.dir),
      ["packages/c", "packages/b"],
    );
  });

  void test("対象自身は結果に含めない", () => {
    const entries = [
      {
        dir: "packages/a",
        data: {},
        name: "a",
        missing: false,
      },
    ];
    assert.deepStrictEqual(collectTransitiveDependencies(entries, "packages/a"), []);
  });

  void test("存在しない対象を拒否する", () => {
    assert.throws(() => collectTransitiveDependencies([], "packages/none"), /見つかりません/u);
  });

  void test("循環依存を拒否する", () => {
    const entries = [
      {
        dir: "packages/a",
        data: { dependencies: { b: "workspace:*" } },
        name: "a",
        missing: false,
      },
      {
        dir: "packages/b",
        data: { dependencies: { a: "workspace:*" } },
        name: "b",
        missing: false,
      },
    ];
    assert.throws(() => collectTransitiveDependencies(entries, "packages/a"), /循環依存/u);
  });
});

void describe("expandWorkspacePattern", () => {
  void test("ワイルドカードなしではそのまま返す", () => {
    assert.deepStrictEqual(expandWorkspacePattern("/tmp/none", "packages/a"), ["packages/a"]);
  });

  void test("ワイルドカードを展開する", () => {
    const root = mkdtempSync(join(tmpdir(), "scripts-test-"));
    mkdirSync(join(root, "pkgs", "a"), { recursive: true });
    mkdirSync(join(root, "pkgs", "b"), { recursive: true });
    assert.deepStrictEqual(expandWorkspacePattern(root, "pkgs/*"), ["pkgs/a", "pkgs/b"]);
  });
});

void describe("readWorkspaceEntries", () => {
  void test("ワークスペースの一覧を読み取る", () => {
    const root = mkdtempSync(join(tmpdir(), "scripts-test-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["a", "b"] }));
    mkdirSync(join(root, "a"), { recursive: true });
    writeFileSync(join(root, "a", "package.json"), JSON.stringify({ name: "a" }));

    const { entries } = readWorkspaceEntries(root);
    const byDir = new Map(entries.map((entry) => [entry.dir, entry]));
    assert.strictEqual(byDir.get("a")?.name, "a");
    assert.strictEqual(byDir.get("b")?.missing, true);
  });

  void test("workspaces なしを拒否する", () => {
    const root = mkdtempSync(join(tmpdir(), "scripts-test-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({}));
    assert.throws(() => readWorkspaceEntries(root), /workspaces/u);
  });
});
