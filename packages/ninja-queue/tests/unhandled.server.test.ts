import { test, expect, describe } from "vite-plus/test";

import { NinjaQueue } from "../src/index.js";

describe("Node.js の未処理 Rejection", () => {
  test("個別に await しない拒否タスクでも unhandledRejection を発生させない", async () => {
    // 準備
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const queue = new NinjaQueue({
      autoStart: false,
      concurrency: 2,
    });

    try {
      // 実行
      for (let index = 0; index < 3; index++) {
        void queue.add(() => {
          throw new Error(`sync-${index}`);
        });
      }
      for (let index = 0; index < 2; index++) {
        void queue.add(async () => {
          throw new Error(`async-${index}`);
        });
      }
      const summaryPromise = queue.waitAll();
      queue.resume();
      const summary = await summaryPromise;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });

      // 検証
      expect(summary).toStrictEqual({
        total: 5,
        aborted: 0,
        rejected: 5,
        fulfilled: 0,
      });
      expect(unhandled).toStrictEqual([]);
      expect(queue.getSnapshot().isIdle).toBe(true);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
