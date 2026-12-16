import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { mergeChangelog } from "../release/append-changelog.mjs";

void describe("mergeChangelog", () => {
  void test("先頭に空行を挟んで追記する", () => {
    assert.strictEqual(
      mergeChangelog("# Changelog\n\nold\n", "## v1.0.0\n\nbody\n"),
      "# Changelog\n\n## v1.0.0\n\nbody\n\nold\n",
    );
  });

  void test("改行なしの1行にも追記する", () => {
    assert.strictEqual(mergeChangelog("# Changelog", "## v1.0.0\n"), "# Changelog\n## v1.0.0\n");
  });

  void test("空の追記でも形を保つ", () => {
    assert.strictEqual(mergeChangelog("# Changelog\n\nold\n", ""), "# Changelog\n\n\nold\n");
  });
});
