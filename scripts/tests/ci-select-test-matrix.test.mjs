import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync, mkdirSync, renameSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import {
  getChangedFiles,
  buildMatrixOutputs,
  isIgnoredForPackages,
  resolveChangeContext,
  selectAffectedPackages,
} from "../ci/select-test-matrix.mjs";

const SAMPLE_ENTRIES = [
  {
    dir: "packages/core",
    data: { name: "@example/core" },
    name: "@example/core",
    path: "/repo/packages/core/package.json",
    missing: false,
  },
  {
    dir: "packages/mid",
    data: {
      name: "@example/mid",
      peerDependencies: { "@example/core": "workspace:*" },
    },
    name: "@example/mid",
    path: "/repo/packages/mid/package.json",
    missing: false,
  },
  {
    dir: "packages/app",
    data: {
      name: "@example/app",
      devDependencies: { "@example/mid": "workspace:*" },
    },
    name: "@example/app",
    path: "/repo/packages/app/package.json",
    missing: false,
  },
  {
    dir: "packages/client",
    data: { name: "@example/client" },
    name: "@example/client",
    path: "/repo/packages/client/package.json",
    missing: false,
  },
  {
    dir: "packages/client-react",
    data: { name: "@example/client-react" },
    name: "@example/client-react",
    path: "/repo/packages/client-react/package.json",
    missing: false,
  },
  {
    dir: "website",
    data: { name: "website" },
    name: "website",
    path: "/repo/website/package.json",
    missing: false,
  },
];

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
  }).trim();
}

function createTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "ci-select-test-matrix-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");

  return dir;
}

void describe("isIgnoredForPackages", () => {
  void test("ドキュメントや非パッケージ関連スクリプトを無視対象と判定する", () => {
    assert.strictEqual(isIgnoredForPackages("README.md"), true);
    assert.strictEqual(isIgnoredForPackages("website/blume.config.ts"), true);
    assert.strictEqual(isIgnoredForPackages("scripts/release/commit.mjs"), true);
    assert.strictEqual(isIgnoredForPackages("scripts/tests/foo.test.mjs"), true);
    assert.strictEqual(isIgnoredForPackages("scripts/ci/create-update-issue.mjs"), true);
    assert.strictEqual(isIgnoredForPackages("scripts/ci/install-playwright.mjs"), true);
    assert.strictEqual(isIgnoredForPackages("scripts/check-skills.mjs"), true);
    assert.strictEqual(isIgnoredForPackages("skills/foo/SKILL.md"), true);
    assert.strictEqual(isIgnoredForPackages(".github/workflows/release.yml"), true);
  });

  void test("ルート設定やパッケージ検証用 CI スクリプトは無視しない", () => {
    assert.strictEqual(isIgnoredForPackages("package.json"), false);
    assert.strictEqual(isIgnoredForPackages("pnpm-lock.yaml"), false);
    assert.strictEqual(isIgnoredForPackages(".config/vite.config.ts"), false);
    assert.strictEqual(isIgnoredForPackages(".github/workflows/ci.yml"), false);
    assert.strictEqual(isIgnoredForPackages("scripts/ci/verify-packages.mjs"), false);
    assert.strictEqual(isIgnoredForPackages("scripts/ci/build-dependencies.mjs"), false);
    assert.strictEqual(isIgnoredForPackages("scripts/ci/run-package-tests.mjs"), false);
  });
});

void describe("selectAffectedPackages", () => {
  void test("直接変更されたパッケージにのみ changedRef を付与し、逆依存パッケージは全件実行の対象にする", () => {
    const selected = selectAffectedPackages(
      SAMPLE_ENTRIES,
      ["packages/core/src/index.ts"],
      "abc1234",
    );
    assert.deepStrictEqual(selected, [
      {
        name: "core",
        directory: "packages/core",
        changedRef: "abc1234",
      },
      {
        name: "mid",
        directory: "packages/mid",
        changedRef: "",
      },
      {
        name: "app",
        directory: "packages/app",
        changedRef: "",
      },
    ]);
  });

  void test("依存先と依存元を同時変更した場合も依存元は全件実行にする", () => {
    const selected = selectAffectedPackages(
      SAMPLE_ENTRIES,
      ["packages/core/src/index.ts", "packages/mid/src/index.ts"],
      "abc1234",
    );
    assert.deepStrictEqual(selected, [
      {
        name: "core",
        directory: "packages/core",
        changedRef: "abc1234",
      },
      {
        name: "mid",
        directory: "packages/mid",
        changedRef: "",
      },
      {
        name: "app",
        directory: "packages/app",
        changedRef: "",
      },
    ]);
  });

  void test("パッケージ内の設定ファイル変更時は changedRef を空にして全件実行にする", () => {
    const selectedPkgJson = selectAffectedPackages(
      SAMPLE_ENTRIES,
      ["packages/client/package.json"],
      "abc1234",
    );
    assert.deepStrictEqual(selectedPkgJson, [
      {
        name: "client",
        directory: "packages/client",
        changedRef: "",
      },
    ]);

    const selectedViteConfig = selectAffectedPackages(
      SAMPLE_ENTRIES,
      ["packages/client/.config/vite.browser.config.ts"],
      "abc1234",
    );
    assert.deepStrictEqual(selectedViteConfig, [
      {
        name: "client",
        directory: "packages/client",
        changedRef: "",
      },
    ]);
  });

  void test("baseRef が null（省略時）なら全対象パッケージの changedRef を空にする", () => {
    const selected = selectAffectedPackages(SAMPLE_ENTRIES, ["packages/client/src/index.ts"]);
    assert.deepStrictEqual(selected, [
      {
        name: "client",
        directory: "packages/client",
        changedRef: "",
      },
    ]);
  });

  void test("ディレクトリー名の前方一致で別パッケージに誤マッチしない", () => {
    const selected = selectAffectedPackages(
      SAMPLE_ENTRIES,
      ["packages/client-react/src/App.tsx"],
      "abc1234",
    );
    assert.deepStrictEqual(selected, [
      {
        name: "client-react",
        directory: "packages/client-react",
        changedRef: "abc1234",
      },
    ]);
  });

  void test("相対パス表記や末尾スラッシュ付きディレクトリーを正規化して判定する", () => {
    const entries = [
      {
        dir: "./packages/core/",
        data: { name: "@example/core" },
        name: "@example/core",
        path: "/repo/packages/core/package.json",
        missing: false,
      },
    ];
    const selected = selectAffectedPackages(entries, ["packages/core/src/index.ts"], "abc1234");
    assert.deepStrictEqual(selected, [
      {
        name: "core",
        directory: "packages/core",
        changedRef: "abc1234",
      },
    ]);
  });

  void test("循環依存があっても無限ループせず対象パッケージを返す", () => {
    const entries = [
      {
        dir: "packages/a",
        data: {
          name: "@example/a",
          dependencies: { "@example/b": "workspace:*" },
        },
        name: "@example/a",
        path: "/repo/packages/a/package.json",
        missing: false,
      },
      {
        dir: "packages/b",
        data: {
          name: "@example/b",
          dependencies: { "@example/a": "workspace:*" },
        },
        name: "@example/b",
        path: "/repo/packages/b/package.json",
        missing: false,
      },
    ];
    const selected = selectAffectedPackages(entries, ["packages/a/src/index.ts"], "abc1234");
    assert.deepStrictEqual(selected, [
      {
        name: "a",
        directory: "packages/a",
        changedRef: "",
      },
      {
        name: "b",
        directory: "packages/b",
        changedRef: "",
      },
    ]);
  });

  void test("非パッケージの変更だけなら空配列を返す", () => {
    const selected = selectAffectedPackages(
      SAMPLE_ENTRIES,
      ["website/blume.config.ts", "scripts/release/commit.mjs"],
      "abc1234",
    );
    assert.deepStrictEqual(selected, []);
  });

  void test("変更一覧が空配列なら空配列を返す", () => {
    const selected = selectAffectedPackages(SAMPLE_ENTRIES, [], "abc1234");
    assert.deepStrictEqual(selected, []);
  });

  void test("ルート設定が変更された場合は全パッケージの changedRef を空にする", () => {
    const selected = selectAffectedPackages(SAMPLE_ENTRIES, ["pnpm-lock.yaml"], "abc1234");
    assert.deepStrictEqual(
      selected.map((pkg) => pkg.name),
      ["core", "mid", "app", "client", "client-react"],
    );
    assert.ok(selected.every((pkg) => pkg.changedRef === ""));
  });

  void test("変更一覧が null の場合は全パッケージの changedRef を空にする", () => {
    const selected = selectAffectedPackages(SAMPLE_ENTRIES, null, "abc1234");
    assert.deepStrictEqual(
      selected.map((pkg) => pkg.name),
      ["core", "mid", "app", "client", "client-react"],
    );
    assert.ok(selected.every((pkg) => pkg.changedRef === ""));
  });

  void test("missing なワークスペースがある場合は例外を投げる", () => {
    assert.throws(
      () =>
        selectAffectedPackages(
          [
            {
              dir: "packages/missing",
              path: "/repo/packages/missing/package.json",
              missing: true,
            },
          ],
          [],
        ),
      /package\.json が見つかりません/u,
    );
  });

  void test("テスト対象ワークスペースが 0 件の場合は例外を投げる", () => {
    assert.throws(
      () =>
        selectAffectedPackages(
          [
            {
              dir: "website",
              data: { name: "website" },
              name: "website",
              path: "/repo/website/package.json",
              missing: false,
            },
          ],
          [],
        ),
      /テスト対象ワークスペースがありません/u,
    );
  });
});

void describe("buildMatrixOutputs", () => {
  void test("サーバー専用とブラウザー対応の matrix とフラグを分けて出力する", () => {
    const outputs = buildMatrixOutputs(
      SAMPLE_ENTRIES,
      ["packages/core/src/index.ts"],
      (dir) => dir === "packages/app",
      "abc1234",
    );

    assert.deepStrictEqual(JSON.parse(outputs.server_only_matrix), {
      package: [
        {
          name: "core",
          directory: "packages/core",
          changedRef: "abc1234",
        },
        {
          name: "mid",
          directory: "packages/mid",
          changedRef: "",
        },
      ],
    });
    assert.deepStrictEqual(JSON.parse(outputs.browser_capable_matrix), {
      package: [
        {
          name: "app",
          directory: "packages/app",
          changedRef: "",
        },
      ],
    });
    assert.strictEqual(outputs.run_server_only_tests, "true");
    assert.strictEqual(outputs.run_browser_capable_tests, "true");
    assert.strictEqual(outputs.run_package, "true");
    assert.deepStrictEqual(JSON.parse(outputs.package_directories), [
      "packages/core",
      "packages/mid",
      "packages/app",
    ]);
  });

  void test("サーバー専用のみ変更時は run_browser_capable_tests を false にする", () => {
    const outputs = buildMatrixOutputs(
      SAMPLE_ENTRIES,
      ["packages/client/src/index.ts"],
      (dir) => dir === "packages/client-react",
      "abc1234",
    );

    assert.strictEqual(outputs.run_server_only_tests, "true");
    assert.strictEqual(outputs.run_browser_capable_tests, "false");
    assert.strictEqual(outputs.run_package, "true");
  });

  void test("ブラウザー対応のみ変更時は run_server_only_tests を false にする", () => {
    const outputs = buildMatrixOutputs(
      SAMPLE_ENTRIES,
      ["packages/client-react/src/App.tsx"],
      (dir) => dir === "packages/client-react",
      "abc1234",
    );

    assert.strictEqual(outputs.run_server_only_tests, "false");
    assert.strictEqual(outputs.run_browser_capable_tests, "true");
    assert.strictEqual(outputs.run_package, "true");
  });

  void test("対象パッケージが 0 件のときは実行フラグをすべて false にする", () => {
    const outputs = buildMatrixOutputs(
      SAMPLE_ENTRIES,
      ["website/docs/index.mdx"],
      (dir) => dir === "packages/client-react",
      "abc1234",
    );

    assert.strictEqual(outputs.run_server_only_tests, "false");
    assert.strictEqual(outputs.run_browser_capable_tests, "false");
    assert.strictEqual(outputs.run_package, "false");
    assert.deepStrictEqual(JSON.parse(outputs.package_directories), []);
  });

  void test("スキル定義のみ変更時は実行フラグをすべて false にする", () => {
    const outputs = buildMatrixOutputs(
      SAMPLE_ENTRIES,
      ["skills/foo/SKILL.md"],
      () => false,
      "abc1234",
    );

    assert.strictEqual(outputs.run_server_only_tests, "false");
    assert.strictEqual(outputs.run_browser_capable_tests, "false");
    assert.strictEqual(outputs.run_package, "false");
    assert.deepStrictEqual(JSON.parse(outputs.server_only_matrix), { package: [] });
    assert.deepStrictEqual(JSON.parse(outputs.browser_capable_matrix), { package: [] });
    assert.deepStrictEqual(JSON.parse(outputs.package_directories), []);
  });

  void test("private パッケージのみ変更時は run_package を false にする", () => {
    const entries = [
      {
        dir: "packages/internal",
        data: {
          name: "internal",
          private: true,
        },
        name: "internal",
        path: "packages/internal/package.json",
        missing: false,
      },
    ];

    const outputs = buildMatrixOutputs(
      entries,
      ["packages/internal/src/index.ts"],
      () => false,
      "abc1234",
    );

    assert.strictEqual(outputs.run_server_only_tests, "true");
    assert.strictEqual(outputs.run_package, "false");
    assert.deepStrictEqual(JSON.parse(outputs.package_directories), []);
  });

  void test("private パッケージ変更が依存元の非 private パッケージに波及した場合は非 private のみ package_directories に含める", () => {
    const entries = [
      {
        dir: "packages/internal",
        data: {
          name: "internal",
          private: true,
        },
        name: "internal",
        path: "packages/internal/package.json",
        missing: false,
      },
      {
        dir: "packages/public-app",
        data: {
          name: "public-app",
          dependencies: {
            internal: "workspace:*",
          },
        },
        name: "public-app",
        path: "packages/public-app/package.json",
        missing: false,
      },
    ];

    const outputs = buildMatrixOutputs(
      entries,
      ["packages/internal/src/index.ts"],
      () => false,
      "abc1234",
    );

    assert.strictEqual(outputs.run_package, "true");
    assert.deepStrictEqual(JSON.parse(outputs.package_directories), ["packages/public-app"]);
  });
});

void describe("getChangedFiles / resolveChangeContext", () => {
  void test("pull_request と push でリネーム元・先を含む差分ファイルを取得する", () => {
    const repoDir = createTempRepo();

    try {
      mkdirSync(join(repoDir, "packages/core/src"), { recursive: true });
      mkdirSync(join(repoDir, "packages/app/src"), { recursive: true });
      writeFileSync(join(repoDir, "packages/core/src/a.ts"), "export const a = 1;\n");
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-m", "initial");
      const baseSha = git(repoDir, "rev-parse", "HEAD");

      renameSync(join(repoDir, "packages/core/src/a.ts"), join(repoDir, "packages/app/src/a.ts"));
      git(repoDir, "add", "-A");
      git(repoDir, "commit", "-m", "move file");
      const headSha = git(repoDir, "rev-parse", "HEAD");

      const prFiles = getChangedFiles(
        {
          EVENT_NAME: "pull_request",
          PR_BASE_SHA: baseSha,
        },
        repoDir,
      );
      assert.deepStrictEqual(prFiles?.toSorted(), [
        "packages/app/src/a.ts",
        "packages/core/src/a.ts",
      ]);

      const pushFiles = getChangedFiles(
        {
          EVENT_NAME: "push",
          PUSH_BEFORE_SHA: baseSha,
        },
        repoDir,
      );
      assert.deepStrictEqual(pushFiles?.toSorted(), [
        "packages/app/src/a.ts",
        "packages/core/src/a.ts",
      ]);

      const emptyFiles = getChangedFiles(
        {
          EVENT_NAME: "push",
          PUSH_BEFORE_SHA: headSha,
        },
        repoDir,
      );
      assert.deepStrictEqual(emptyFiles, []);
    } finally {
      rmSync(repoDir, {
        force: true,
        recursive: true,
      });
    }
  });

  void test("pull_request でベースブランチが先行していても merge-base を baseRef に解決する", () => {
    const repoDir = createTempRepo();

    try {
      mkdirSync(join(repoDir, "packages/core/src"), { recursive: true });
      writeFileSync(join(repoDir, "packages/core/src/a.ts"), "export const a = 1;\n");
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-m", "common base");
      const mergeBaseSha = git(repoDir, "rev-parse", "HEAD");

      git(repoDir, "checkout", "-b", "feature");
      writeFileSync(join(repoDir, "packages/core/src/b.ts"), "export const b = 2;\n");
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-m", "feature commit");

      git(repoDir, "checkout", "main");
      writeFileSync(join(repoDir, "README.md"), "main advance\n");
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-m", "main commit");
      const mainTipSha = git(repoDir, "rev-parse", "HEAD");

      git(repoDir, "checkout", "feature");

      const context = resolveChangeContext(
        {
          EVENT_NAME: "pull_request",
          PR_BASE_SHA: mainTipSha,
        },
        repoDir,
      );
      assert.strictEqual(context.baseRef, mergeBaseSha);
      assert.deepStrictEqual(context.changedFiles, ["packages/core/src/b.ts"]);
    } finally {
      rmSync(repoDir, {
        force: true,
        recursive: true,
      });
    }
  });

  void test("ZERO_SHA・未知イベント・存在しない SHA は null にフォールバックする", () => {
    const repoDir = createTempRepo();

    try {
      writeFileSync(join(repoDir, "README.md"), "hello\n");
      git(repoDir, "add", ".");
      git(repoDir, "commit", "-m", "initial");

      assert.strictEqual(
        getChangedFiles(
          {
            EVENT_NAME: "push",
            PUSH_BEFORE_SHA: "0000000000000000000000000000000000000000",
          },
          repoDir,
        ),
        null,
      );
      assert.strictEqual(
        getChangedFiles(
          {
            EVENT_NAME: "pull_request",
            PR_BASE_SHA: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
          repoDir,
        ),
        null,
      );
      assert.strictEqual(
        getChangedFiles(
          {
            EVENT_NAME: "push",
            PUSH_BEFORE_SHA: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
          repoDir,
        ),
        null,
      );
      assert.strictEqual(getChangedFiles({ EVENT_NAME: "workflow_dispatch" }, repoDir), null);
    } finally {
      rmSync(repoDir, {
        force: true,
        recursive: true,
      });
    }
  });
});
