import assert from "node:assert/strict";
import { test, describe } from "node:test";

import {
  parseIssueUrl,
  buildIssueBody,
  parseIssueList,
  categorizeFiles,
  findIssueNumber,
  parseChangedFiles,
} from "../ci/create-update-issue.mjs";

void describe("parseChangedFiles", () => {
  void test("空行と前後の空白を除く", () => {
    assert.deepStrictEqual(parseChangedFiles("package.json\n\n  pnpm-lock.yaml  \n"), [
      "package.json",
      "pnpm-lock.yaml",
    ]);
  });

  void test("空文字列では空配列を返す", () => {
    assert.deepStrictEqual(parseChangedFiles(""), []);
  });
});

void describe("categorizeFiles", () => {
  void test("依存関係のファイルをまとめる", () => {
    const groups = categorizeFiles([
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "packages/client/package.json",
    ]);
    assert.deepStrictEqual(groups, [
      {
        files: [
          "package.json",
          "pnpm-lock.yaml",
          "pnpm-workspace.yaml",
          "packages/client/package.json",
        ],
        title: "依存関係",
      },
    ]);
  });

  void test("mise・スキル・GitHub Actions を分類する", () => {
    const groups = categorizeFiles([
      ".config/mise.toml",
      "website/.config/mise.toml",
      "skills-lock.json",
      ".github/workflows/ci.yml",
    ]);
    assert.deepStrictEqual(groups, [
      {
        files: [".config/mise.toml", "website/.config/mise.toml"],
        title: "mise",
      },
      {
        files: ["skills-lock.json"],
        title: "エージェントスキル",
      },
      {
        files: [".github/workflows/ci.yml"],
        title: "GitHub Actions",
      },
    ]);
  });

  void test("該当しないファイルはその他に入れる", () => {
    const groups = categorizeFiles(["README.md"]);
    assert.deepStrictEqual(groups, [
      {
        files: ["README.md"],
        title: "その他",
      },
    ]);
  });

  void test("該当がなければ空配列を返す", () => {
    assert.deepStrictEqual(categorizeFiles([]), []);
  });
});

void describe("buildIssueBody", () => {
  void test("変更の要約と分類を見出し付きで出す", () => {
    const body = buildIssueBody({
      files: ["package.json", ".config/mise.toml"],
      runUrl: "https://github.com/acme/repo/actions/runs/1",
      shortstat: "2 files changed, 4 insertions(+), 2 deletions(-)",
      artifactName: "update.patch",
    });
    assert.match(body, /`mise update` による自動更新です。/u);
    assert.match(body, /変更: 2 files changed, 4 insertions\(\+\), 2 deletions\(-\)/u);
    assert.match(body, /実行: https:\/\/github\.com\/acme\/repo\/actions\/runs\/1/u);
    assert.match(body, /### 依存関係\n\n- `package\.json`/u);
    assert.match(body, /### mise\n\n- `\.config\/mise\.toml`/u);
    assert.match(body, /`update\.patch` アーティファクト/u);
    assert.ok(body.endsWith("\n"));
  });

  void test("実行 URL がなければその行を出さない", () => {
    const body = buildIssueBody({
      files: ["README.md"],
      runUrl: null,
      shortstat: "1 file changed, 1 insertion(+)",
      artifactName: null,
    });
    assert.ok(!body.includes("実行:"));
    assert.ok(!body.includes("アーティファクト"));
    assert.match(body, /### その他\n\n- `README\.md`/u);
  });
});

void describe("parseIssueList", () => {
  void test("番号とタイトルを取り出す", () => {
    assert.deepStrictEqual(
      parseIssueList('[{"number":1,"title":"依存関係の更新"},{"number":2,"title":"other"}]'),
      [
        {
          title: "依存関係の更新",
          number: 1,
        },
        {
          title: "other",
          number: 2,
        },
      ],
    );
  });

  void test("空文字列では空配列を返す", () => {
    assert.deepStrictEqual(parseIssueList(""), []);
  });

  void test("配列でない入力を拒否する", () => {
    assert.throws(() => parseIssueList('{"number":1}'));
  });

  void test("JSON でない入力を拒否する", () => {
    assert.throws(() => parseIssueList("not json"));
  });
});

void describe("findIssueNumber", () => {
  const issues = [
    {
      title: "別の Issue",
      number: 3,
    },
    {
      title: "依存関係の更新",
      number: 7,
    },
  ];

  void test("タイトルが一致する番号を返す", () => {
    assert.strictEqual(findIssueNumber(issues, "依存関係の更新"), 7);
  });

  void test("一致がなければ null を返す", () => {
    assert.strictEqual(findIssueNumber(issues, "存在しない"), null);
  });
});

void describe("parseIssueUrl", () => {
  void test("URL から番号を取り出す", () => {
    assert.deepStrictEqual(parseIssueUrl("https://github.com/acme/repo/issues/42\n"), {
      url: "https://github.com/acme/repo/issues/42",
      number: 42,
    });
  });

  void test("URL でない入力を拒否する", () => {
    assert.throws(() => parseIssueUrl("42"));
  });
});
