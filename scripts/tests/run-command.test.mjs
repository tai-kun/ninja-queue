import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { parseFixFlag, formatCommand, runCommandOrThrow } from "../lib/run-command.mjs";

void describe("formatCommand", () => {
  void test("コマンドと引数を空白区切りにする", () => {
    assert.strictEqual(formatCommand("git", ["tag", "-a", "v1"]), "git tag -a v1");
  });
});

void describe("parseFixFlag", () => {
  void test("既定では検証のみを行う", () => {
    assert.deepStrictEqual(parseFixFlag([]), { fix: false });
  });

  void test("--fix を受け付ける", () => {
    assert.deepStrictEqual(parseFixFlag(["--fix"]), { fix: true });
  });

  void test("不明な引数を拒否する", () => {
    assert.throws(() => parseFixFlag(["--unknown"]), /不明な引数/u);
  });
});

void describe("runCommandOrThrow", () => {
  void test("成功するコマンドを受け付ける", () => {
    runCommandOrThrow(process.execPath, ["--version"], { stdio: "ignore" });
  });

  void test("非ゼロ終了を拒否する", () => {
    assert.throws(
      () => runCommandOrThrow(process.execPath, ["-e", "process.exit(1)"], { stdio: "ignore" }),
      /終了コード: 1/u,
    );
  });

  void test("存在しないコマンドを拒否する", () => {
    assert.throws(
      () => runCommandOrThrow("scripts-test-missing-command", [], { stdio: "ignore" }),
      /起動できませんでした/u,
    );
  });
});
