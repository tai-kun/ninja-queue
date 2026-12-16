import assert from "node:assert/strict";
import { rmSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import {
  rewriteTsconfigReferences,
  readTsconfigReferencePaths,
  syncRootTsconfigReferences,
  expectedRootTsconfigReferences,
  normalizeTsconfigReferencePath,
  assertRootTsconfigReferencesMatch,
} from "../lib/tsconfig-references.mjs";
import { ValidationError } from "../lib/validation-error.mjs";

function createTempRoot() {
  return mkdtempSync(join(tmpdir(), "scripts-test-"));
}

function touchJson(path) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "{}\n");
}

const SORTED_TSCONFIG = `{
  "files": [],
  "references": [
    { "path": "./.config/tsconfig.json" },
    { "path": "./packages/a" },
    { "path": "./packages/b" }
  ]
}
`;

void describe("normalizeTsconfigReferencePath", () => {
  void test("先頭の ./ と末尾のスラッシュ、バックスラッシュを除く", () => {
    // 準備
    const inputs = ["./packages/a/", "packages\\a\\", ".\\website\\"];

    // 実行
    const normalized = inputs.map(normalizeTsconfigReferencePath);

    // 検証
    assert.deepStrictEqual(normalized, ["packages/a", "packages/a", "website"]);
  });
});

void describe("expectedRootTsconfigReferences", () => {
  void test("tsconfig を持つワークスペースのみを ./. 付きで辞書順に返す", () => {
    // 準備
    const rootDir = createTempRoot();

    try {
      touchJson(join(rootDir, ".config", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "a", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "b", "package.json"));
      touchJson(join(rootDir, "website", "tsconfig.json"));

      // 実行
      const references = expectedRootTsconfigReferences(
        ["packages/b", "website", "packages/a"],
        rootDir,
      );

      // 検証
      assert.deepStrictEqual(references, ["./.config/tsconfig.json", "./packages/a", "./website"]);
    } finally {
      rmSync(rootDir, {
        force: true,
        recursive: true,
      });
    }
  });
});

void describe("readTsconfigReferencePaths", () => {
  void test("references 配列の path をすべて読み取る", () => {
    // 準備
    const content = SORTED_TSCONFIG;

    // 実行
    const paths = readTsconfigReferencePaths(content);

    // 検証
    assert.deepStrictEqual(paths, ["./.config/tsconfig.json", "./packages/a", "./packages/b"]);
  });

  void test("references 配列がなければ ValidationError を投げる", () => {
    // 準備
    const content = '{\n  "files": []\n}\n';

    // 実行
    const run = () => readTsconfigReferencePaths(content, "root/tsconfig.json");

    // 検証
    assert.throws(run, ValidationError);
  });
});

void describe("rewriteTsconfigReferences", () => {
  void test("テンプレート形式を保ち重複排除・辞書順ソートした配列に書き換える", () => {
    // 準備
    const content = `{
  "files": [],
  "references": [
    { "path": "./packages/b" },
    { "path": "./packages/a/" },
    { "path": "./.config/tsconfig.json" },
    { "path": "./packages/a" }
  ]
}
`;

    // 実行
    const rewritten = rewriteTsconfigReferences(content, [
      "./packages/b",
      "./.config/tsconfig.json",
      "./packages/a",
    ]);

    // 検証
    assert.strictEqual(rewritten, SORTED_TSCONFIG);
  });

  void test("変更が不要なら入力と同一の文字列を返す", () => {
    // 準備
    const content = SORTED_TSCONFIG;

    // 実行
    const rewritten = rewriteTsconfigReferences(content, [
      "./packages/b",
      "./packages/a",
      "./.config/tsconfig.json",
    ]);

    // 検証
    assert.strictEqual(rewritten, content);
  });

  void test("CRLF 入力では CRLF を維持する", () => {
    // 準備
    const content = '{\r\n  "references": [\r\n    { "path": "./packages/a" }\r\n  ]\r\n}\r\n';

    // 実行
    const rewritten = rewriteTsconfigReferences(content, ["./packages/b", "./packages/a"]);

    // 検証
    assert.strictEqual(
      rewritten,
      '{\r\n  "references": [\r\n    { "path": "./packages/a" },\r\n    { "path": "./packages/b" }\r\n  ]\r\n}\r\n',
    );
  });

  void test("空配列を [] に書き換える", () => {
    // 準備
    const content = SORTED_TSCONFIG;

    // 実行
    const rewritten = rewriteTsconfigReferences(content, []);

    // 検証
    assert.strictEqual(rewritten, `{\n  "files": [],\n  "references": []\n}\n`);
  });
});

void describe("syncRootTsconfigReferences", () => {
  void test("references を書き換え、2 回目は変更なしで false を返す", () => {
    // 準備
    const rootDir = createTempRoot();

    try {
      writeFileSync(
        join(rootDir, "tsconfig.json"),
        `{
  "files": [],
  "references": [
    { "path": "./packages/old" }
  ]
}
`,
      );
      touchJson(join(rootDir, ".config", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "a", "tsconfig.json"));

      // 実行
      const first = syncRootTsconfigReferences(["packages/a"], rootDir);
      const afterFirst = readFileSync(join(rootDir, "tsconfig.json"), "utf8");
      const second = syncRootTsconfigReferences(["packages/a"], rootDir);
      const afterSecond = readFileSync(join(rootDir, "tsconfig.json"), "utf8");

      // 検証
      assert.strictEqual(first, true);
      assert.strictEqual(
        afterFirst,
        `{
  "files": [],
  "references": [
    { "path": "./.config/tsconfig.json" },
    { "path": "./packages/a" }
  ]
}
`,
      );
      assert.strictEqual(second, false);
      assert.strictEqual(afterSecond, afterFirst);
    } finally {
      rmSync(rootDir, {
        force: true,
        recursive: true,
      });
    }
  });
});

void describe("assertRootTsconfigReferencesMatch", () => {
  void test("references がワークスペース構成と一致すれば通る", () => {
    // 準備
    const rootDir = createTempRoot();

    try {
      writeFileSync(join(rootDir, "tsconfig.json"), SORTED_TSCONFIG);
      touchJson(join(rootDir, ".config", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "a", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "b", "tsconfig.json"));

      // 実行
      const run = () => assertRootTsconfigReferencesMatch(["packages/a", "packages/b"], rootDir);

      // 検証
      assert.doesNotThrow(run);
    } finally {
      rmSync(rootDir, {
        force: true,
        recursive: true,
      });
    }
  });

  void test("references が不足していれば ValidationError を投げる", () => {
    // 準備
    const rootDir = createTempRoot();

    try {
      writeFileSync(join(rootDir, "tsconfig.json"), SORTED_TSCONFIG);
      touchJson(join(rootDir, ".config", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "a", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "b", "tsconfig.json"));
      touchJson(join(rootDir, "packages", "c", "tsconfig.json"));

      // 実行
      const run = () =>
        assertRootTsconfigReferencesMatch(["packages/a", "packages/b", "packages/c"], rootDir);

      // 検証
      assert.throws(run, ValidationError);
    } finally {
      rmSync(rootDir, {
        force: true,
        recursive: true,
      });
    }
  });
});
