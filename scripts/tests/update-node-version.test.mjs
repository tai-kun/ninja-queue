import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test, describe } from "node:test";

import {
  parseArgs,
  readMiseNodeSpec,
  computeNodePolicy,
  evaluateCompliance,
  updateJsonEnginesNode,
  updateMiseNodeVersion,
  findNextFutureLtsMajor,
  selectSupportedLtsLines,
  updateReadmeNodeSummary,
  findLatestReleasesByMajor,
} from "../update-node-version.mjs";

const SCRIPT = resolve(import.meta.dirname, "../update-node-version.mjs");

const SAMPLE_SCHEDULE = {
  v20: {
    end: "2026-04-30",
    lts: "2023-10-24",
    start: "2023-04-18",
    codename: "Iron",
    maintenance: "2024-10-22",
  },
  v22: {
    end: "2027-04-30",
    lts: "2024-10-29",
    start: "2024-04-24",
    codename: "Jod",
    maintenance: "2025-10-21",
  },
  v24: {
    end: "2028-04-30",
    lts: "2025-10-28",
    start: "2025-05-06",
    codename: "Krypton",
    maintenance: "2026-10-20",
  },
  v25: {
    end: "2026-06-01",
    start: "2025-10-15",
  },
  v26: {
    end: "2029-04-30",
    lts: "2026-10-28",
    start: "2026-05-05",
    codename: "Lithium",
    maintenance: "2027-10-20",
  },
  v27: {
    end: "2030-04-30",
    lts: "2027-10-20",
    alpha: "2026-10-28",
    start: "2027-04-22",
    codename: "",
  },
};

const SAMPLE_DIST_INDEX = [
  {
    date: "2026-12-03",
    version: "v24.23.1",
    security: false,
  },
  {
    date: "2026-11-30",
    version: "v24.23.0",
    security: false,
  },
  {
    date: "2026-11-10",
    version: "v24.22.3",
    security: true,
  },
  {
    date: "2026-11-11",
    version: "v22.23.5",
    security: true,
  },
  {
    date: "2026-11-30",
    version: "v26.14.0",
    security: false,
  },
  {
    date: "2026-11-10",
    version: "v26.13.1",
    security: true,
  },
  {
    date: "2028-01-15",
    version: "v27.5.0",
    security: false,
  },
  {
    date: "2028-01-10",
    version: "v27.4.1",
    security: true,
  },
];

void describe("parseArgs", () => {
  void test("既定値と各種オプションを解析する", () => {
    assert.deepStrictEqual(parseArgs([]), {
      fix: false,
      help: false,
      upgradeLts: false,
      cooldownDays: 3,
      eolWarningDays: 90,
    });
    assert.deepStrictEqual(
      parseArgs(["--fix", "--upgrade-lts", "--cooldown-days=5", "--eol-warning-days", "60"]),
      {
        fix: true,
        help: false,
        upgradeLts: true,
        cooldownDays: 5,
        eolWarningDays: 60,
      },
    );
  });

  void test("不正な引数を拒否する", () => {
    assert.throws(() => parseArgs(["--unknown"]), /不明な引数/u);
    assert.throws(() => parseArgs(["--cooldown-days=-1"]), /0 以上の整数/u);
  });
});

void describe("selectSupportedLtsLines / findNextFutureLtsMajor", () => {
  void test("EOL 済みや非 LTS の v25 を除き、サポート中の LTS だけを返す", () => {
    const lines = selectSupportedLtsLines(SAMPLE_SCHEDULE, "2026-12-04");
    assert.deepStrictEqual(
      lines.map((line) => ({
        major: line.major,
        status: line.status,
      })),
      [
        {
          major: 22,
          status: "maintenance",
        },
        {
          major: 24,
          status: "maintenance",
        },
        {
          major: 26,
          status: "active",
        },
      ],
    );
    assert.strictEqual(findNextFutureLtsMajor(SAMPLE_SCHEDULE, 26), 27);
  });

  void test("v27 が LTS 入りした後は奇数メジャー v27 も Active LTS に含め次は v28 とする", () => {
    const lines = selectSupportedLtsLines(SAMPLE_SCHEDULE, "2027-11-01");
    assert.deepStrictEqual(
      lines.map((line) => ({
        major: line.major,
        status: line.status,
      })),
      [
        {
          major: 24,
          status: "maintenance",
        },
        {
          major: 26,
          status: "maintenance",
        },
        {
          major: 27,
          status: "active",
        },
      ],
    );
    assert.strictEqual(findNextFutureLtsMajor(SAMPLE_SCHEDULE, 27), 28);
  });
});

void describe("findLatestReleasesByMajor", () => {
  void test("通常リリースはクールダウン期間を考慮し、セキュリティーパッチは即時適用する", () => {
    const releases = findLatestReleasesByMajor(SAMPLE_DIST_INDEX, 24, "2026-12-04", 3);
    assert.strictEqual(releases.latest.version, "24.23.1");
    assert.strictEqual(releases.latestEligible.version, "24.23.0");
    assert.strictEqual(releases.latestSecurity.version, "24.22.3");

    const withUrgentSec = [
      {
        date: "2026-12-04",
        version: "v24.23.2",
        security: true,
      },
      ...SAMPLE_DIST_INDEX,
    ];
    const urgent = findLatestReleasesByMajor(withUrgentSec, 24, "2026-12-04", 3);
    assert.strictEqual(urgent.latestEligible.version, "24.23.2");
  });
});

void describe("computeNodePolicy / evaluateCompliance", () => {
  void test("通常時は現行メジャーの最新適格版を選び、v27 以降を含む engines.node を算出する", () => {
    const policy = computeNodePolicy({
      today: "2026-12-04",
      schedule: SAMPLE_SCHEDULE,
      distIndex: SAMPLE_DIST_INDEX,
      currentMiseSpec: "24.23.0",
    });

    assert.strictEqual(policy.targetMiseVersion, "24.23.0");
    assert.strictEqual(policy.rootEnginesNode, "^22.23.5 || ^24.22.3 || ^26.13.1 || >=27.0.0");
    assert.strictEqual(policy.packageEnginesNode, ">=22.0.0");

    const check = evaluateCompliance({
      policy,
      rootEnginesNode: policy.rootEnginesNode,
      packageEnginesMap: { "packages/server/package.json": ">=22.0.0" },
    });
    assert.deepStrictEqual(check.errors, []);
  });

  void test("EOL 猶予期間内では最新の Active LTS（v27）への自動移行を提案し検証を失敗させる", () => {
    const policy = computeNodePolicy({
      today: "2028-03-01",
      schedule: SAMPLE_SCHEDULE,
      distIndex: SAMPLE_DIST_INDEX,
      currentMiseSpec: "24.23.0",
    });

    assert.strictEqual(policy.needsMajorUpgrade, true);
    assert.strictEqual(policy.targetMajor, 27);
    assert.strictEqual(policy.targetMiseVersion, "27.5.0");
    assert.strictEqual(policy.rootEnginesNode, "^24.22.3 || ^26.13.1 || ^27.4.1 || >=28.0.0");
    assert.strictEqual(policy.packageEnginesNode, ">=24.0.0");

    const check = evaluateCompliance({
      policy,
      rootEnginesNode: "^22.23.5 || ^24.22.3 || ^26.13.1 || >=27.0.0",
      packageEnginesMap: { "packages/server/package.json": ">=22.0.0" },
    });
    assert.ok(check.errors.some((message) => message.includes("EOL を迎えます")));
    assert.ok(check.errors.some((message) => message.includes("EOL 済みの Node.js 22 系")));
  });

  void test("セキュリティーパッチ未適用の mise.toml と古い engines.node を検出する", () => {
    const policy = computeNodePolicy({
      today: "2026-12-04",
      schedule: SAMPLE_SCHEDULE,
      distIndex: SAMPLE_DIST_INDEX,
      currentMiseSpec: "24.22.0",
    });

    const check = evaluateCompliance({
      policy,
      rootEnginesNode: "^22.22.2 || ^24.15.0 || >=26.0.0",
      packageEnginesMap: { "packages/server/package.json": ">=22.0.0" },
    });
    assert.ok(check.errors.some((message) => message.includes("セキュリティーパッチ")));
    assert.ok(check.errors.some((message) => message.includes("Node.js 22 系下限")));
  });
});

void describe("ファイル更新ヘルパー", () => {
  void test("mise.toml・package.json・README.md の Node.js 記載を更新する", () => {
    const mise = '[tools]\nnode = "24"\npnpm = "12"\n';
    assert.strictEqual(readMiseNodeSpec(mise).major, 24);
    assert.strictEqual(
      updateMiseNodeVersion(mise, "24.23.0"),
      '[tools]\nnode = "24.23.0"\npnpm = "12"\n',
    );

    const pkgResult = updateJsonEnginesNode(
      '{\n  "engines": {\n    "node": ">=22.0.0"\n  }\n}\n',
      ">=24.0.0",
    );
    assert.strictEqual(pkgResult.changed, true);
    assert.match(pkgResult.content, />=24\.0\.0/u);

    const readmeResult = updateReadmeNodeSummary(
      "Node.js は 22.22.2 以上の 22 系が必要です（24 系を推奨）。\n",
      "Node.js は 22.23.5 以上の 22 系が必要です（24 系を推奨）。",
    );
    assert.strictEqual(readmeResult.found, true);
    assert.match(readmeResult.content, /22\.23\.5/u);
  });
});

void describe("update-node-version CLI", () => {
  void test("--help が使い方を示して終了コード 0 で終わる", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方:/u);
  });
});
