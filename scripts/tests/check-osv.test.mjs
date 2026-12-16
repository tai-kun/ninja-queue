import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, describe } from "node:test";

import {
  parseArgs,
  countBySeverity,
  extractFindings,
  filterViolations,
  severityFromLabel,
  severityFromScore,
} from "../check-osv.mjs";
import { ROOT } from "../lib/project-paths.mjs";

void describe("parseArgs", () => {
  void test("既定値は critical を返す", () => {
    assert.deepStrictEqual(parseArgs([]), {
      help: false,
      minSeverity: "critical",
    });
  });

  void test("--min-severity を受け付ける", () => {
    assert.deepStrictEqual(parseArgs(["--min-severity=high"]), {
      help: false,
      minSeverity: "high",
    });
  });

  void test("不正な重大度や不明な引数を拒否する", () => {
    assert.throws(() => parseArgs(["--min-severity=invalid"]), /値が不正/u);
    assert.throws(() => parseArgs(["--unknown"]), /不明な引数/u);
  });
});

void describe("severityFromScore / severityFromLabel", () => {
  void test("CVSS スコアから重大度を判定する", () => {
    assert.strictEqual(severityFromScore("9.8"), "critical");
    assert.strictEqual(severityFromScore("7.5"), "high");
    assert.strictEqual(severityFromScore("5.0"), "medium");
    assert.strictEqual(severityFromScore("2.1"), "low");
    assert.strictEqual(severityFromScore(""), "unknown");
  });

  void test("ラベルから重大度を判定する", () => {
    assert.strictEqual(severityFromLabel("CRITICAL"), "critical");
    assert.strictEqual(severityFromLabel("MODERATE"), "medium");
    assert.strictEqual(severityFromLabel("LOW"), "low");
    assert.strictEqual(severityFromLabel(undefined), "unknown");
  });
});

void describe("extractFindings / filterViolations / countBySeverity", () => {
  const sampleReport = {
    results: [
      {
        packages: [
          {
            groups: [
              {
                ids: ["GHSA-crit"],
                max_severity: "9.1",
              },
              {
                ids: ["GHSA-high"],
                max_severity: "7.6",
              },
              {
                ids: ["GHSA-med"],
                max_severity: "",
              },
            ],
            package: {
              name: "example",
              version: "1.0.0",
            },
            vulnerabilities: [
              {
                id: "GHSA-med",
                database_specific: { severity: "MODERATE" },
              },
            ],
          },
        ],
      },
    ],
  };

  void test("OSV レポートから脆弱性一覧・集計・しきい値判定を行う", () => {
    const findings = extractFindings(sampleReport);
    assert.strictEqual(findings.length, 3);
    assert.deepStrictEqual(countBySeverity(findings), {
      low: 0,
      high: 1,
      medium: 1,
      unknown: 0,
      critical: 1,
    });
    assert.deepStrictEqual(
      filterViolations(findings, "critical").map((item) => item.ids[0]),
      ["GHSA-crit"],
    );
    assert.deepStrictEqual(
      filterViolations(findings, "high").map((item) => item.ids[0]),
      ["GHSA-crit", "GHSA-high"],
    );
  });
});

void describe("check-osv CLI", () => {
  void test("--help が使い方を示して終了コード 0 で終わる", () => {
    const result = spawnSync(process.execPath, ["scripts/check-osv.mjs", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });
});
