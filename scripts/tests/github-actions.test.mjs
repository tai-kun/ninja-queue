import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import { appendOutput, appendOutputs, appendSummary } from "../lib/github-actions.mjs";

function saveEnv() {
  return { ...process.env };
}

function restoreEnv(saved) {
  for (const key of Object.keys(process.env)) {
    delete process.env[key];
  }

  Object.assign(process.env, saved);
}

function prepareOutputPath(name) {
  const dir = mkdtempSync(join(tmpdir(), "github-actions-test-"));

  return join(dir, name);
}

void describe("appendOutput", () => {
  void test("単行の値を追記する", () => {
    const savedEnv = saveEnv();

    try {
      const outputPath = prepareOutputPath("output");
      process.env.GITHUB_OUTPUT = outputPath;

      appendOutput("score", "100");
      assert.strictEqual(readFileSync(outputPath, "utf8"), "score=100\n");
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("複数行の値を heredoc 形式で追記する", () => {
    const savedEnv = saveEnv();

    try {
      const outputPath = prepareOutputPath("output");
      process.env.GITHUB_OUTPUT = outputPath;

      appendOutput("body", "line1\nline2");
      assert.match(
        readFileSync(outputPath, "utf8"),
        /^body<<(?<delimiter>\S+)\nline1\nline2\n\k<delimiter>\n$/u,
      );
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("区切り文字が値に含まれないものになる", () => {
    const savedEnv = saveEnv();

    try {
      const outputPath = prepareOutputPath("output");
      process.env.GITHUB_OUTPUT = outputPath;

      appendOutput("body", "before\nEOF\nafter");
      assert.match(
        readFileSync(outputPath, "utf8"),
        /^body<<(?<delimiter>\S+)\nbefore\nEOF\nafter\n\k<delimiter>\n$/u,
      );
      assert.ok(!readFileSync(outputPath, "utf8").includes("body<<EOF\n"));
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("呼び出すたびに追記する", () => {
    const savedEnv = saveEnv();

    try {
      const outputPath = prepareOutputPath("output");
      process.env.GITHUB_OUTPUT = outputPath;

      appendOutput("first", "one");
      appendOutput("second", "two");
      assert.strictEqual(readFileSync(outputPath, "utf8"), "first=one\nsecond=two\n");
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("GITHUB_OUTPUT 未設定時は Error を投げる", () => {
    const savedEnv = saveEnv();

    try {
      delete process.env.GITHUB_OUTPUT;
      assert.throws(() => {
        appendOutput("key", "value");
      }, Error);
    } finally {
      restoreEnv(savedEnv);
    }
  });
});

void describe("appendOutputs", () => {
  void test("複数件をまとめて追記する", () => {
    const savedEnv = saveEnv();

    try {
      const outputPath = prepareOutputPath("output");
      process.env.GITHUB_OUTPUT = outputPath;

      appendOutputs({
        first: "one",
        second: "two",
      });
      assert.strictEqual(readFileSync(outputPath, "utf8"), "first=one\nsecond=two\n");
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("GITHUB_OUTPUT 未設定時は Error を投げる", () => {
    const savedEnv = saveEnv();

    try {
      delete process.env.GITHUB_OUTPUT;
      assert.throws(() => {
        appendOutputs({ key: "value" });
      }, Error);
    } finally {
      restoreEnv(savedEnv);
    }
  });
});

void describe("appendSummary", () => {
  void test("末尾に改行を付けて追記する", () => {
    const savedEnv = saveEnv();

    try {
      const summaryPath = prepareOutputPath("summary");
      process.env.GITHUB_STEP_SUMMARY = summaryPath;

      appendSummary("## 見出し");
      assert.strictEqual(readFileSync(summaryPath, "utf8"), "## 見出し\n");
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("既存の内容に追記する", () => {
    const savedEnv = saveEnv();

    try {
      const summaryPath = prepareOutputPath("summary");
      process.env.GITHUB_STEP_SUMMARY = summaryPath;

      appendSummary("1 行目");
      appendSummary("2 行目");
      assert.strictEqual(readFileSync(summaryPath, "utf8"), "1 行目\n2 行目\n");
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("末尾の改行は重複させない", () => {
    const savedEnv = saveEnv();

    try {
      const summaryPath = prepareOutputPath("summary");
      process.env.GITHUB_STEP_SUMMARY = summaryPath;

      appendSummary("## 見出し\n");
      assert.strictEqual(readFileSync(summaryPath, "utf8"), "## 見出し\n");
    } finally {
      restoreEnv(savedEnv);
    }
  });

  void test("GITHUB_STEP_SUMMARY 未設定時は Error を投げる", () => {
    const savedEnv = saveEnv();

    try {
      delete process.env.GITHUB_STEP_SUMMARY;
      assert.throws(() => {
        appendSummary("## 見出し");
      }, Error);
    } finally {
      restoreEnv(savedEnv);
    }
  });
});
