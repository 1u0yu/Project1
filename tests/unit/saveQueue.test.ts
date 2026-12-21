import { describe, expect, it } from "vitest";
import { createSerialSaver } from "../../src/features/notes/saveQueue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createSerialSaver", () => {
  it("runs tasks strictly in order, one after another", async () => {
    const enqueue = createSerialSaver();
    const log: string[] = [];
    const gate = deferred<void>();

    const first = enqueue(async () => {
      log.push("a-start");
      await gate.promise;
      log.push("a-end");
      return "a";
    });
    const second = enqueue(async () => {
      log.push("b-start");
      log.push("b-end");
      return "b";
    });

    // 第一个任务未完成前，第二个不可能开始
    await Promise.resolve();
    expect(log).toEqual(["a-start"]);

    gate.resolve();
    await expect(first).resolves.toBe("a");
    await expect(second).resolves.toBe("b");
    expect(log).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  it("keeps running subsequent tasks after a failure", async () => {
    const enqueue = createSerialSaver();
    const failed = enqueue(async () => {
      throw new Error("disk full");
    });
    const next = enqueue(async () => "ok");

    await expect(failed).rejects.toThrow("disk full");
    await expect(next).resolves.toBe("ok");
  });

  it("returns each task's own result to its caller", async () => {
    const enqueue = createSerialSaver();
    const gate = deferred<number>();
    const a = enqueue(() => gate.promise);
    const b = enqueue(async () => 2);
    gate.resolve(1);
    await expect(Promise.all([a, b])).resolves.toEqual([1, 2]);
  });
});
