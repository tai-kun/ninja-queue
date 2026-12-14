import { existsSync } from "node:fs";
import { join } from "node:path";

import { parsePackagesArg } from "../../lib/cli-arguments.mjs";
import { validateCliOptions, validatePackagesOption } from "../../lib/cli-options.mjs";
import { validatePackageName } from "../../lib/input-validators.mjs";
import { askText, askYesNo, askPackageKind } from "../../lib/interactive-prompts.mjs";
import {
  ROOT,
  dirForPackageName,
  defaultPackageName,
  sortByTemplateOrder,
  TEMPLATE_SOURCE_ROOT,
} from "../../lib/template-constants.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";
import { findPlanProblem } from "../../lib/workspace-checks.mjs";
import { loadCreateContext } from "./create-context.mjs";

/**
 * @typedef {object} CreateConfig
 * @property {import("../../lib/template-constants.mjs").PackagePlan[]} packages 追加するパッケージの計画です。
 * @property {boolean} runInstall 最後に pnpm install を実行するかどうかです。
 * @property {string} owner GitHub オーナー名です。
 * @property {string} homepage 既存パッケージの homepage です。
 * @property {string} repositoryUrl 既存パッケージの repository.url です。
 * @property {string} workspacePath 更新する `*.code-workspace` の相対パスです。
 * @property {string[]} existingNames 収集時点の既存ワークスペースのパッケージ名です。
 */
function uniqueDefaultName(kind, scope, plans, existingNames) {
  const base = defaultPackageName(kind, scope);

  for (let suffix = 1; suffix <= 1000; suffix++) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    const dir = dirForPackageName(candidate);
    const problem = findPlanProblem(plans, existingNames, [], kind, candidate, dir);

    // findPlanProblem は init の移動元（packages/<kind>）を例外扱いするため、配置先の存在は別途確認します。
    if (problem === undefined && !existsSync(join(ROOT, dir))) {
      return candidate;
    }
  }

  throw new ValidationError(
    `パッケージ（${kind}）の既定名を決められませんでした。--packages で名前を指定してください。`,
  );
}

function sortPlans(plans) {
  return sortByTemplateOrder(plans);
}

function buildCreatePlans(selections, context) {
  const plans = [];
  const availableKinds = context.availablePackages.map((pkg) => pkg.kind);

  for (const { kind, rename } of selections) {
    if (!availableKinds.includes(kind)) {
      throw new ValidationError(
        `${TEMPLATE_SOURCE_ROOT}/${kind}: テンプレートがありません。利用できる種類は ${availableKinds.join("、")} です。先に mise init を実行してください。`,
      );
    }

    let name;

    if (rename === undefined) {
      name = uniqueDefaultName(kind, context.scope, plans, context.existingNames);
    } else {
      const nameError = validatePackageName(rename);

      if (nameError !== undefined) {
        throw new ValidationError(`パッケージ（${kind}）の名前が不正です。${nameError}`);
      }

      const dir = dirForPackageName(rename);
      const problem = findPlanProblem(plans, context.existingNames, [], kind, rename, dir);

      if (problem !== undefined) {
        throw new ValidationError(problem);
      }

      if (existsSync(join(ROOT, dir))) {
        throw new ValidationError(`配置先 ${dir} は既に存在します。別の名前にしてください。`);
      }

      name = rename;
    }

    plans.push({
      dir: dirForPackageName(name),
      kind,
      name,
    });
  }

  return sortPlans(plans);
}

async function askCreatePlans(ask, context) {
  const plans = [];

  for (;;) {
    const kind = await askPackageKind(ask, context.availablePackages);

    for (;;) {
      const name = await askText(ask, `パッケージ（${kind}）の名前`, {
        validate: validatePackageName,
      });
      const dir = dirForPackageName(name);
      const problem = findPlanProblem(plans, context.existingNames, [], kind, name, dir);

      if (problem !== undefined || existsSync(join(ROOT, dir))) {
        console.log(problem ?? `配置先 ${dir} は既に存在します。別の名前にしてください。`);
        continue;
      }

      plans.push({
        dir,
        kind,
        name,
      });
      break;
    }

    const more = await askYesNo(ask, "さらにパッケージを追加しますか", false);

    if (!more) {
      break;
    }
  }

  return sortPlans(plans);
}

async function resolveCreatePlans(args, ask, context) {
  const raw = args.get("packages");

  if (typeof raw === "string") {
    return buildCreatePlans(parsePackagesArg(raw), context);
  }

  if (raw === true) {
    throw new ValidationError(
      "--packages には値が必要です。--packages=<選択> の形式で指定してください。",
    );
  }

  return askCreatePlans(ask, context);
}

async function resolveRunInstall(args, ask) {
  if (args.has("skip-install")) {
    return false;
  }

  return askYesNo(ask, "最後に pnpm install を実行しますか", true);
}

async function collectCreateConfig(ask, args, context) {
  const packages = await resolveCreatePlans(args, ask, context);
  const runInstall = await resolveRunInstall(args, ask);

  return {
    owner: context.owner,
    homepage: context.homepage,
    packages,
    runInstall,
    existingNames: context.existingNames,
    repositoryUrl: context.repositoryUrl,
    workspacePath: context.workspacePath,
  };
}

const CREATE_STRING_OPTIONS = ["packages"];

const CREATE_BOOLEAN_FLAGS = ["skip-install", "help"];

function validateCreateCliArgs(args) {
  validateCliOptions(args, {
    booleanFlags: CREATE_BOOLEAN_FLAGS,
    stringOptions: CREATE_STRING_OPTIONS,
  });
  validatePackagesOption(args);
}

function printCreateHelp() {
  console.log(`使い方: mise create [options]（または node scripts/create/run.mjs [options]）

scripts/templates/ に保持したテンプレートから packages/ にパッケージを追加します。
mise init で初期化したリポジトリーで使用してください。
指定されなかった項目は対話形式で尋ねます。--packages を指定した場合も最後の実行確認に 1 行（y/n）が必要です。

例:
  mise create --packages=server-client=@acme/shared,client-react=@acme/ui --skip-install

options:
  --packages=<選択>  追加するパッケージ（カンマ区切り。候補は scripts/templates に実在する種類。空要素なし）
                     同じ種類を複数回指定できます。2 件目以降は kind=名前 形式で重複しない名前を指定してください。
                     名前を変更する場合は kind=名前 形式（例: server=@acme/api）。
                     名前を省略した場合、既存と衝突するときは -2、-3 … を自動で付けます。
  --skip-install     最後の pnpm install を省略します（値を付けないこと）
  --help             この表示を出します（値を付けないこと。他の引数より優先します）

注意:
  位置引数・単一ダッシュ・-- 単体・引数の重複・文字列オプションの値なし指定・未知の引数・--packages の空要素や不明な種類はエラーになります。
  検証に失敗した場合は何も変更しません。
  実行確認は --packages 指定時も必要です（標準入力がパイプの場合は y/n を 1 行追加してください）。`);
}

export {
  askCreatePlans,
  printCreateHelp,
  buildCreatePlans,
  loadCreateContext,
  collectCreateConfig,
  validateCreateCliArgs,
};
