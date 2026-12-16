import assert from "node:assert/strict";
import { test, describe } from "node:test";

import { topologicalOrder } from "../lib/topological-order.mjs";

function pkg(dir, name, dependencies = []) {
  return {
    dir,
    name,
    dependencyNames: new Set(dependencies),
  };
}

void describe("topologicalOrder", () => {
  void test("依存先が先になる順序を返す", () => {
    const order = topologicalOrder([pkg("a", "a", ["b"]), pkg("b", "b", ["c"]), pkg("c", "c")]);
    assert.deepStrictEqual(order, ["c", "b", "a"]);
  });

  void test("依存がなければディレクトリー名の昇順にする", () => {
    const order = topologicalOrder([pkg("b", "b"), pkg("a", "a"), pkg("c", "c")]);
    assert.deepStrictEqual(order, ["a", "b", "c"]);
  });

  void test("外部依存は無視する", () => {
    const order = topologicalOrder([pkg("a", "a", ["react", "b"]), pkg("b", "b")]);
    assert.deepStrictEqual(order, ["b", "a"]);
  });

  void test("自己依存は無視する", () => {
    const order = topologicalOrder([pkg("a", "a", ["a"])]);
    assert.deepStrictEqual(order, ["a"]);
  });

  void test("循環依存を拒否する", () => {
    assert.throws(
      () => topologicalOrder([pkg("a", "a", ["b"]), pkg("b", "b", ["a"])]),
      /循環依存/u,
    );
  });
});
