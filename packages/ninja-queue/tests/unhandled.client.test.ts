import { test, describe } from "vite-plus/test";

import { NinjaQueue, QueueClosedError } from "../src/index.js";

describe("ブラウザーの未処理 Rejection", () => {
  test("個別に await しない拒否・中断タスクでも unhandledrejection を発生させない", async ({
    expect,
  }) => {
    // 準備
    const unhandled: unknown[] = [];
    const onUnhandled = (event: PromiseRejectionEvent): void => {
      unhandled.push(event.reason);
      event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onUnhandled);
    const queue = new NinjaQueue({
      autoStart: false,
      concurrency: 2,
    });

    try {
      // 実行
      for (let index = 0; index < 2; index++) {
        void queue.add(() => {
          throw new Error(`sync-${index}`);
        });
      }
      for (let index = 0; index < 2; index++) {
        void queue.add(async () => {
          throw new Error(`async-${index}`);
        });
      }
      const abortedTask = queue.add(() => "aborted", { name: "aborted" });
      const summaryPromise = queue.waitAll();
      abortedTask.cancel("cancelled");

      queue.resume();
      const summary = await summaryPromise;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });

      // 検証
      expect(summary).toStrictEqual({
        total: 5,
        aborted: 1,
        rejected: 4,
        fulfilled: 0,
      });
      expect(unhandled).toStrictEqual([]);
      expect(queue.getSnapshot().isIdle).toBe(true);
    } finally {
      window.removeEventListener("unhandledrejection", onUnhandled);
    }
  });

  test("閉鎖中の add を未 await にしても unhandledrejection を発生させない", async ({ expect }) => {
    // 準備
    const unhandled: unknown[] = [];
    const onUnhandled = (event: PromiseRejectionEvent): void => {
      unhandled.push(event.reason);
      event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onUnhandled);
    const queue = new NinjaQueue();
    queue.close();

    try {
      // 実行
      const closedPromise = queue.add(() => "closed");
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });

      // 検証
      expect(closedPromise.status).toBe("rejected");
      if (closedPromise.status === "rejected") {
        expect(closedPromise.reason).toBeInstanceOf(QueueClosedError);
      }
      expect(unhandled).toStrictEqual([]);
    } finally {
      window.removeEventListener("unhandledrejection", onUnhandled);
    }
  });
});
