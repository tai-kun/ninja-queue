import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { backoffSeconds, isRateLimitError } from "../release/publish-npm.mjs";

void describe("isRateLimitError", () => {
  void test("429 を含む出力を検出する", () => {
    assert.strictEqual(isRateLimitError("npm error 429 Too Many Requests"), true);
  });

  void test("too many requests の表記を検出する", () => {
    assert.strictEqual(isRateLimitError("Too Many Requests, retry later"), true);
  });

  void test("rate limit の表記を検出する", () => {
    assert.strictEqual(isRateLimitError("Rate Limit exceeded"), true);
  });

  void test("通常のエラーを検出しない", () => {
    assert.strictEqual(isRateLimitError("npm error code E404 Not Found"), false);
  });

  void test("空の出力を検出しない", () => {
    assert.strictEqual(isRateLimitError(""), false);
  });
});

void describe("backoffSeconds", () => {
  void test("初回は基準秒数を返す", () => {
    assert.strictEqual(backoffSeconds(1, 30), 30);
  });

  void test("2 回目は倍になる", () => {
    assert.strictEqual(backoffSeconds(2, 30), 60);
  });

  void test("3 回目は 4 倍になる", () => {
    assert.strictEqual(backoffSeconds(3, 30), 120);
  });
});
