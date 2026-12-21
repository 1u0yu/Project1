/**
 * 各窗口把「立即保存未落盘内容并返回是否成功」的处理函数登记到这里。
 * 后端 `flush-request` 事件（退出、切换数据目录前）和设置页的前置检查都会调用 flushAllWindows()，
 * 只有所有窗口都报告成功，退出/切换才会继续，从而避免任何窗口丢失最后 500ms 内的输入。
 */
export type FlushHandler = () => boolean | Promise<boolean>;

const handlers = new Set<FlushHandler>();

/** 登记一个落盘处理函数，返回注销函数（供 useEffect 清理）。 */
export function registerFlushHandler(handler: FlushHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/** 调用当前窗口内所有已登记的落盘处理函数；任一失败或抛错都返回 false。 */
export async function flushAllWindows(): Promise<boolean> {
  const snapshot = [...handlers];
  if (snapshot.length === 0) return true;
  const results = await Promise.all(
    snapshot.map(async (handler) => {
      try {
        return (await handler()) !== false;
      } catch {
        return false;
      }
    }),
  );
  return results.every(Boolean);
}
