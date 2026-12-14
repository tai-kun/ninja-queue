import { parseArgsOrShowHelp } from "../lib/cli-arguments.mjs";
import { runPnpmInstall } from "../lib/commands.mjs";
import { askYesNo, createAsker } from "../lib/interactive-prompts.mjs";
import { assertSupportedNodeVersion } from "../lib/node-version.mjs";
import { ValidationError } from "../lib/validation-error.mjs";
import { applyCreate } from "./lib/apply-create.mjs";
import {
  printCreateHelp,
  loadCreateContext,
  collectCreateConfig,
  validateCreateCliArgs,
} from "./lib/collect-create-config.mjs";

async function confirmCreate(ask, config) {
  console.log("");
  console.log("以下の内容でパッケージを追加します。");
  console.log(`  GitHub: ${config.owner}`);
  console.log(`  homepage: ${config.homepage}`);
  console.log(`  repository.url: ${config.repositoryUrl}`);
  console.log(`  VS Code ワークスペース: ${config.workspacePath}`);
  console.log("  パッケージ:");
  for (const plan of config.packages) {
    console.log(`    - ${plan.kind}: ${plan.name} → ${plan.dir}`);
  }

  console.log(`  pnpm install: ${config.runInstall ? "実行する" : "実行しない"}`);

  return askYesNo(ask, "実行しますか", true);
}

async function main() {
  assertSupportedNodeVersion();

  const args = parseArgsOrShowHelp(process.argv.slice(2), printCreateHelp);

  if (args === undefined) {
    return;
  }

  validateCreateCliArgs(args);
  const context = loadCreateContext();
  const asker = createAsker();

  try {
    const config = await collectCreateConfig(asker.ask, args, context);
    const confirmed = await confirmCreate(asker.ask, config);

    if (!confirmed) {
      console.log("中止しました。何も変更していません。");

      return;
    }

    try {
      applyCreate(config);
    } catch (error) {
      if (error instanceof ValidationError) {
        throw error;
      }

      const detail = error instanceof Error ? error.message : String(error);

      throw new Error(
        `${detail}（部分的に変更されている可能性があります。git status で確認してください。）`,
        { cause: error },
      );
    }

    let installOk = true;

    if (config.runInstall) {
      console.log("pnpm install を実行します。");
      installOk = runPnpmInstall();

      if (!installOk) {
        console.log("pnpm install に失敗しました。手動で実行してください。");
      }
    } else {
      console.log("pnpm install を省略しました。必要に応じて手動で実行してください。");
    }

    console.log("");
    if (installOk) {
      console.log("パッケージの追加が完了しました。");
    } else {
      console.log(
        "パッケージのファイル変更は完了しましたが、pnpm install に失敗しました。手動で再実行してください。",
      );
    }

    for (const plan of config.packages) {
      console.log(`  パッケージ: ${plan.name}（${plan.dir}）`);
    }

    console.log("  mise create を再度実行すると、さらにパッケージを追加できます。");
  } finally {
    asker.close();
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof ValidationError) {
    console.error(`検証に失敗しました。何も変更していません。${error.message}`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }

  process.exitCode = 1;
}
