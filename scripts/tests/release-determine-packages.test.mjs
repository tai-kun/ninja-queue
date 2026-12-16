import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { selectReleaseTag, buildReleaseMessage } from "../release/determine-packages.mjs";

void describe("buildReleaseMessage", () => {
  void test("複数パッケージの文面を作る", () => {
    assert.strictEqual(
      buildReleaseMessage({
        count: 2,
        names: ["aaa", "bbb"],
        version: "1.2.3",
        firstTag: "aaa@1.2.3",
        nonPrivateCount: 3,
      }),
      "release: v1.2.3 (x2)\n- aaa\n- bbb",
    );
  });

  void test("単一パッケージ全体公開の文面を作る", () => {
    assert.strictEqual(
      buildReleaseMessage({
        count: 1,
        names: ["aaa"],
        version: "1.2.3",
        firstTag: "aaa@1.2.3",
        nonPrivateCount: 1,
      }),
      "release: v1.2.3",
    );
  });

  void test("単一パッケージ指定公開の文面を作る", () => {
    assert.strictEqual(
      buildReleaseMessage({
        count: 1,
        names: ["bbb"],
        version: "2.0.0",
        firstTag: "bbb@2.0.0",
        nonPrivateCount: 3,
      }),
      "release: bbb@2.0.0",
    );
  });
});

void describe("selectReleaseTag", () => {
  void test("複数パッケージでは集約タグを選ぶ", () => {
    assert.strictEqual(
      selectReleaseTag({
        count: 2,
        version: "1.2.3",
        firstTag: "aaa@1.2.3",
      }),
      "v1.2.3",
    );
  });

  void test("単一パッケージでは先頭タグを選ぶ", () => {
    assert.strictEqual(
      selectReleaseTag({
        count: 1,
        version: "1.2.3",
        firstTag: "aaa@1.2.3",
      }),
      "aaa@1.2.3",
    );
  });
});
