#!/usr/bin/env node

import { releaseCount } from "../lib/environment.mjs";
import { issueNotice } from "../lib/github-actions.mjs";
import { isMainModule } from "../lib/main-module.mjs";
import { ROOT } from "../lib/project-paths.mjs";
import { parseReleaseList } from "../lib/release-list.mjs";
import { runCommandOrThrow } from "../lib/run-command.mjs";

function runGit(args) {
  runCommandOrThrow("git", args, {
    cwd: ROOT,
    stdio: "inherit",
  });
}

function main() {
  const listText = process.env.LIST ?? "";
  const releaseTag = process.env.RELEASE_TAG ?? "";
  const tags = [];

  for (const { name, version } of parseReleaseList(listText)) {
    const tag = `${name}@${version}`;
    runGit(["tag", "-a", tag, "-m", tag]);
    tags.push(tag);
  }

  if (releaseCount() > 1 && releaseTag !== "") {
    runGit(["tag", "-a", releaseTag, "-m", releaseTag]);
    tags.push(releaseTag);
  }

  if (tags.length === 0) {
    issueNotice("作成するタグがありません。");

    return;
  }

  runGit(["push", "--atomic", "origin", ...tags]);
}

if (isMainModule(import.meta.filename)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
