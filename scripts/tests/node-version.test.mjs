import assert from "node:assert/strict";
import { test, describe } from "node:test";

import {
  isSupportedVersion,
  satisfiesNodeRange,
  assertSupportedNodeVersion,
  formatSupportedNodeSummary,
} from "../lib/node-version.mjs";

const SAMPLE_RANGE = "^22.23.5 || ^24.22.3 || ^26.13.1 || >=27.0.0";

void describe("satisfiesNodeRange", () => {
  void test("22.23.5 以降の 22 系を受け付ける", () => {
    assert.strictEqual(satisfiesNodeRange("22.23.5", SAMPLE_RANGE), true);
    assert.strictEqual(satisfiesNodeRange("22.23.4", SAMPLE_RANGE), false);
    assert.strictEqual(satisfiesNodeRange("22.24.0", SAMPLE_RANGE), true);
  });

  void test("24.22.3 以降の 24 系と 26.13.1 以降の 26 系を受け付ける", () => {
    assert.strictEqual(satisfiesNodeRange("24.22.3", SAMPLE_RANGE), true);
    assert.strictEqual(satisfiesNodeRange("24.22.2", SAMPLE_RANGE), false);
    assert.strictEqual(satisfiesNodeRange("26.13.1", SAMPLE_RANGE), true);
    assert.strictEqual(satisfiesNodeRange("26.13.0", SAMPLE_RANGE), false);
  });

  void test("27 系以上を受け付け、非 LTS の 25 系は拒否する", () => {
    assert.strictEqual(satisfiesNodeRange("27.0.0", SAMPLE_RANGE), true);
    assert.strictEqual(satisfiesNodeRange("28.0.0", SAMPLE_RANGE), true);
    assert.strictEqual(satisfiesNodeRange("25.0.0", SAMPLE_RANGE), false);
  });

  void test("数値として解釈できない版を拒否する", () => {
    assert.strictEqual(satisfiesNodeRange("v24.22.3", SAMPLE_RANGE), false);
    assert.strictEqual(isSupportedVersion("v24.22.3"), false);
  });
});

void describe("formatSupportedNodeSummary", () => {
  void test("engines.node の範囲を日本語の説明文へ整形する", () => {
    assert.strictEqual(
      formatSupportedNodeSummary(SAMPLE_RANGE, 24),
      "Node.js は 22.23.5 以上の 22 系、24.22.3 以上の 24 系、26.13.1 以上の 26 系、または 27 系以上が必要です（24 系を推奨）。",
    );
  });
});

void describe("assertSupportedNodeVersion", () => {
  void test("対応範囲の版を受け付ける", () => {
    assertSupportedNodeVersion("24.24.0");
  });

  void test("対応範囲外の版を拒否する", () => {
    assert.throws(() => assertSupportedNodeVersion("20.0.0"), /Node\.js は /u);
  });
});
