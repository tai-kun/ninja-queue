import assert from "node:assert/strict";
import { test, describe } from "node:test";

import {
  parseReleaseList,
  buildDryRunSummary,
  buildResultSummary,
} from "../release/write-summary.mjs";

void describe("parseReleaseList", () => {
  void test("通常の行を解析する", () => {
    const entries = parseReleaseList("packages/a\tpkg-a\t1.0.0\npackages/b\tpkg-b\t2.0.0\n");
    assert.strictEqual(entries.length, 2);
    assert.strictEqual(entries[0].dir, "packages/a");
    assert.strictEqual(entries[0].name, "pkg-a");
    assert.strictEqual(entries[0].version, "1.0.0");
    assert.strictEqual(entries[1].dir, "packages/b");
    assert.strictEqual(entries[1].name, "pkg-b");
    assert.strictEqual(entries[1].version, "2.0.0");
  });

  void test("空行を除く", () => {
    const entries = parseReleaseList("packages/a\tpkg-a\t1.0.0\n\npackages/b\tpkg-b\t2.0.0\n");
    assert.strictEqual(entries.length, 2);
    assert.strictEqual(entries[0].name, "pkg-a");
    assert.strictEqual(entries[1].name, "pkg-b");
  });

  void test("名前が空の行を除く", () => {
    const entries = parseReleaseList("packages/a\t\t1.0.0\npackages/b\tpkg-b\t2.0.0\n");
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].dir, "packages/b");
    assert.strictEqual(entries[0].name, "pkg-b");
    assert.strictEqual(entries[0].version, "2.0.0");
  });
});

void describe("buildResultSummary", () => {
  void test("単数のときは npm と release の行を出す", () => {
    const summary = buildResultSummary({
      listText: "packages/a\tpkg-a\t1.0.0\n",
      releaseTag: "pkg-a@1.0.0",
      repository: "owner/repo",
      releaseCount: "1",
    });
    assert.match(summary, /## リリース結果/u);
    assert.match(summary, /- pkg-a@1\.0\.0/u);
    assert.match(summary, /npm: https:\/\/www\.npmjs\.com\/package\/pkg-a\/v\/1\.0\.0/u);
    assert.match(
      summary,
      /release: https:\/\/github\.com\/owner\/repo\/releases\/tag\/pkg-a@1\.0\.0/u,
    );
    assert.ok(!summary.includes("集約"));
  });

  void test("複数のときは集約行を出し、release 行を出さない", () => {
    const summary = buildResultSummary({
      listText: "packages/a\tpkg-a\t1.0.0\npackages/b\tpkg-b\t1.0.0\n",
      releaseTag: "v1.0.0",
      repository: "owner/repo",
      releaseCount: "2",
    });
    assert.match(summary, /Release: https:\/\/github\.com\/owner\/repo\/releases\/tag\/v1\.0\.0/u);
    assert.match(summary, /2 件分を 1 つに集約/u);
    assert.match(summary, /- pkg-a@1\.0\.0/u);
    assert.match(summary, /- pkg-b@1\.0\.0/u);
    assert.ok(!summary.includes("  - release:"));
  });
});

void describe("buildDryRunSummary", () => {
  void test("表・メッセージ・タグ・デバッグ情報を含む", () => {
    const summary = buildDryRunSummary({
      message: "release: v1.0.0",
      firstTag: "pkg-a@1.0.0",
      listText: "packages/a\tpkg-a\t1.0.0\npackages/b\tpkg-b\t1.0.0\n",
      changelog: "## v1.0.0\n\n- 変更内容",
      nonPrivate: "2",
      releaseTag: "v1.0.0",
      releaseCount: "2",
      releaseVersion: "1.0.0",
    });
    assert.match(summary, /## ドライラン結果/u);
    assert.match(summary, /\| ディレクトリ \| パッケージ \| バージョン \|/u);
    assert.match(summary, /\| --- \| --- \| --- \|/u);
    assert.match(summary, /\| packages\/a \| pkg-a \| 1\.0\.0 \|/u);
    assert.match(summary, /```/u);
    assert.match(summary, /release: v1\.0\.0/u);
    assert.match(summary, /- pkg-a@1\.0\.0/u);
    assert.match(summary, /- pkg-b@1\.0\.0/u);
    assert.match(summary, /- v1\.0\.0 （集約用）/u);
    assert.match(summary, /Release は v1\.0\.0 に 1 つ集約します/u);
    assert.match(summary, /### CHANGELOG 追記内容/u);
    assert.match(summary, /- 変更内容/u);
    assert.match(summary, /- first_tag: pkg-a@1\.0\.0/u);
    assert.match(summary, /- release_tag: v1\.0\.0/u);
    assert.match(summary, /- release_title: v1\.0\.0/u);
    assert.match(summary, /- version: 1\.0\.0/u);
    assert.match(summary, /- count: 2/u);
    assert.match(summary, /- non_private: 2/u);
  });
});
