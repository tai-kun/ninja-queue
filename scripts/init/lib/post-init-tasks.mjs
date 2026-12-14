import { runCommand } from "../../lib/commands.mjs";

function runSkillsInstall() {
  return runCommand(
    "pnpm",
    ["exec", "skills", "experimental_install"],
    "pnpm exec skills experimental_install",
  );
}

function runMiseUpdate() {
  return runCommand("mise", ["update"], "mise update");
}

export { runMiseUpdate, runSkillsInstall };
