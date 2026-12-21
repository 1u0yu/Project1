/**
 * 把保存任务排成串行队列：前一个任务结束后才开始下一个。
 * 用于避免同一窗口内「定时保存」与「失焦/关闭时保存」并发提交同一份草稿。
 * 任务失败不会阻塞后续任务。
 */
export function createSerialSaver() {
  let tail: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
