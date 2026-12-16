#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { requiredEnv } from "../lib/environment.mjs";
import { isMainModule } from "../lib/main-module.mjs";
import { ROOT } from "../lib/project-paths.mjs";

function mergeChangelog(base, entry) {
  const index = base.indexOf("\n");
  const first = index < 0 ? base : base.slice(0, index + 1);
  const rest = index < 0 ? "" : base.slice(index + 1);

  return `${first}\n${entry}${rest}`;
}

function main() {
  const runnerTemp = requiredEnv("RUNNER_TEMP");
  const changelogPath = join(ROOT, "CHANGELOG.md");

  if (!existsSync(changelogPath)) {
    writeFileSync(changelogPath, "# Changelog\n");
  }

  const base = readFileSync(changelogPath, "utf8");
  const entry = readFileSync(join(runnerTemp, "release-changelog.md"), "utf8");
  writeFileSync(changelogPath, mergeChangelog(base, entry));
}

if (isMainModule(import.meta.filename)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

export { mergeChangelog };
