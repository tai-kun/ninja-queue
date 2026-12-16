import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";

import { hasCommand, buildTestCommands, ensureRequiredCommands } from "../ci/run-package-tests.mjs";
import { ROOT } from "../lib/project-paths.mjs";

void describe("buildTestCommands", () => {
  void test("changedRef を指定したときは --coverage を外し、--changed と --passWithNoTests を付ける", () => {
    const commands = buildTestCommands(
      "/repo/packages/server-client",
      "abc1234",
      (path) => path.endsWith("vite.node.config.ts") || path.endsWith("vite.browser.config.ts"),
    );

    assert.deepStrictEqual(commands, [
      {
        args: [
          "exec",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.node.config.ts",
          "--changed",
          "abc1234",
          "--passWithNoTests",
        ],
        command: "pnpm",
        configFile: "vite.node.config.ts",
      },
      {
        args: [
          "exec",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.browser.config.ts",
          "--changed",
          "abc1234",
          "--passWithNoTests",
        ],
        command: "pnpm",
        configFile: "vite.browser.config.ts",
      },
    ]);
  });

  void test("changedRef が空のときは --coverage 付きで全テストのコマンドを組み立てる", () => {
    const commands = buildTestCommands("/repo/packages/server", "", (path) =>
      path.endsWith("vite.node.config.ts"),
    );

    assert.deepStrictEqual(commands, [
      {
        args: [
          "exec",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.node.config.ts",
          "--coverage",
        ],
        command: "pnpm",
        configFile: "vite.node.config.ts",
      },
    ]);
  });

  void test("vite.bun.config.ts が存在する場合は bun ランタイム用のコマンドを組み立てる", () => {
    const commands = buildTestCommands("/repo/packages/server", "", (path) =>
      path.endsWith("vite.bun.config.ts"),
    );

    assert.deepStrictEqual(commands, [
      {
        args: [
          "run",
          "--bun",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.bun.config.ts",
          "--coverage",
        ],
        command: "bun",
        configFile: "vite.bun.config.ts",
      },
    ]);
  });

  void test("node・bun・browser のすべてが存在する場合は順番にコマンドを組み立てる", () => {
    const commands = buildTestCommands("/repo/packages/server-client", "abc1234", () => true);

    assert.deepStrictEqual(commands, [
      {
        args: [
          "exec",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.node.config.ts",
          "--changed",
          "abc1234",
          "--passWithNoTests",
        ],
        command: "pnpm",
        configFile: "vite.node.config.ts",
      },
      {
        args: [
          "run",
          "--bun",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.bun.config.ts",
          "--changed",
          "abc1234",
          "--passWithNoTests",
        ],
        command: "bun",
        configFile: "vite.bun.config.ts",
      },
      {
        args: [
          "exec",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.browser.config.ts",
          "--changed",
          "abc1234",
          "--passWithNoTests",
        ],
        command: "pnpm",
        configFile: "vite.browser.config.ts",
      },
    ]);
  });

  void test("vite.browser.config.ts のみ存在するパッケージのコマンドを組み立てる", () => {
    const commands = buildTestCommands("/repo/packages/client", "", (path) =>
      path.endsWith("vite.browser.config.ts"),
    );

    assert.deepStrictEqual(commands, [
      {
        args: [
          "exec",
          "vp",
          "test",
          "run",
          "--config",
          "./.config/vite.browser.config.ts",
          "--coverage",
        ],
        command: "pnpm",
        configFile: "vite.browser.config.ts",
      },
    ]);
  });

  void test("テスト設定ファイルが 1 つもない場合は例外を投げる", () => {
    assert.throws(
      () => buildTestCommands("/repo/packages/empty", "", () => false),
      /テスト設定ファイルが見つかりません/u,
    );
  });
});

void describe("hasCommand / ensureRequiredCommands", () => {
  void test("実行可能なコマンドで true、存在しないコマンドで false を返す", () => {
    assert.strictEqual(hasCommand(process.execPath), true);
    assert.strictEqual(hasCommand("command-that-does-not-exist-ts-template"), false);
  });

  void test("vite.bun.config.ts があるのに bun が存在しない場合は例外を投げる", () => {
    const commands = buildTestCommands("/repo/packages/server", "", (path) =>
      path.endsWith("vite.bun.config.ts"),
    );

    assert.throws(
      () => ensureRequiredCommands(commands, () => false),
      /vite\.bun\.config\.ts が存在しますが、bun コマンドが見つかりません/u,
    );
  });

  void test("vite.bun.config.ts があり bun が存在する場合は通過する", () => {
    const commands = buildTestCommands("/repo/packages/server", "", (path) =>
      path.endsWith("vite.bun.config.ts"),
    );

    assert.doesNotThrow(() => ensureRequiredCommands(commands, () => true));
  });

  void test("bun を使わないコマンドだけなら bun の有無を確認せず通過する", () => {
    const commands = buildTestCommands("/repo/packages/server", "", (path) =>
      path.endsWith("vite.node.config.ts"),
    );

    assert.doesNotThrow(() =>
      ensureRequiredCommands(commands, () => {
        throw new Error("bun 以外では呼ばれないはず");
      }),
    );
  });
});

void describe("run-package-tests CLI", () => {
  void test("--help が使い方を示して終了コード 0 で終わる", () => {
    const result = spawnSync(process.execPath, ["scripts/ci/run-package-tests.mjs", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /使い方/u);
  });

  void test("引数なしや引数が多すぎる場合は非 0 で終了する", () => {
    const noArgs = spawnSync(process.execPath, ["scripts/ci/run-package-tests.mjs"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.notStrictEqual(noArgs.status, 0);

    const tooManyArgs = spawnSync(
      process.execPath,
      ["scripts/ci/run-package-tests.mjs", "packages/server", "packages/client"],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );
    assert.notStrictEqual(tooManyArgs.status, 0);
  });

  void test("vite.bun.config.ts があるのに bun が見つからない場合は非 0 で終了する", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "run-package-tests-bun-"));

    try {
      mkdirSync(join(tempDir, ".config"), { recursive: true });
      writeFileSync(join(tempDir, ".config", "vite.bun.config.ts"), "export default {};\n");

      const result = spawnSync(process.execPath, ["scripts/ci/run-package-tests.mjs", tempDir], {
        cwd: ROOT,
        env: {
          ...process.env,
          PATH: "",
        },
        encoding: "utf8",
      });

      assert.notStrictEqual(result.status, 0);
      assert.match(result.stderr, /bun コマンドが見つかりません/u);
    } finally {
      rmSync(tempDir, {
        force: true,
        recursive: true,
      });
    }
  });
});
