import { parsePackagesArg } from "../../lib/cli-arguments.mjs";
import { validatePackageName } from "../../lib/input-validators.mjs";
import { askText, askYesNo, askPackageKind } from "../../lib/interactive-prompts.mjs";
import {
  dirForPackageName,
  defaultPackageName,
  sortByTemplateOrder,
  TEMPLATE_PACKAGE_DIRS,
} from "../../lib/template-constants.mjs";
import { ValidationError } from "../../lib/validation-error.mjs";
import { findPlanProblem, readWorkspacePackageNames } from "../../lib/workspace-checks.mjs";

async function askPackagePlans(ask) {
  const existingNames = readWorkspacePackageNames({ excludeTemplateDirs: true });
  const plans = [];

  for (;;) {
    const kind = await askPackageKind(ask);

    for (;;) {
      const name = await askText(ask, `パッケージ（${kind}）の名前`, {
        validate: validatePackageName,
      });
      const dir = dirForPackageName(name);
      // すべてのテンプレートは scripts/templates に移動してから複製するため、テンプレートの配置先は再利用できます。
      const problem = findPlanProblem(plans, existingNames, TEMPLATE_PACKAGE_DIRS, kind, name, dir);

      if (problem !== undefined) {
        console.log(problem);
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

  return sortByTemplateOrder(plans);
}

function buildPackagePlans(selections, scope) {
  const existingNames = readWorkspacePackageNames({ excludeTemplateDirs: true });
  const removableDirs = TEMPLATE_PACKAGE_DIRS;
  const plans = [];

  for (const { kind, rename } of selections) {
    const name = rename ?? defaultPackageName(kind, scope);

    if (rename === undefined && plans.some((plan) => plan.name === name)) {
      throw new ValidationError(
        `--packages で ${kind} を複数回指定する場合は、2 件目以降に名前を指定してください（例: ${kind}=@acme/${kind}-2）。`,
      );
    }

    const nameError = validatePackageName(name);

    if (nameError !== undefined) {
      throw new ValidationError(`パッケージ（${kind}）の名前が不正です。${nameError}`);
    }

    const dir = dirForPackageName(name);
    const problem = findPlanProblem(plans, existingNames, removableDirs, kind, name, dir);

    if (problem !== undefined) {
      throw new ValidationError(problem);
    }

    plans.push({
      dir,
      kind,
      name,
    });
  }

  return plans;
}

async function resolvePackagePlans(args, ask, scope) {
  const raw = args.get("packages");

  if (typeof raw === "string") {
    const selections = parsePackagesArg(raw);

    return buildPackagePlans(selections, scope);
  }

  if (raw === true) {
    throw new ValidationError(
      "--packages には値が必要です。--packages=<選択> の形式で指定してください。",
    );
  }

  return askPackagePlans(ask);
}

export { askPackagePlans, buildPackagePlans, resolvePackagePlans };
