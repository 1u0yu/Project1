import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteMeta } from "../../types";
import { errorMessage } from "../notes/api";
import { boardGet, boardSave, subscribeBoardChanged } from "./api";
import { syncBoardWithNotes } from "./layout";
import type { Board } from "./types";

/** 脑图自身写入 board.json 时使用的事件 source，用于忽略自己触发的 board-changed 回声。 */
export const BOARD_SOURCE = "board";
const SAVE_DELAY = 300;

export interface BoardStateApi {
  board: Board | null;
  loaded: boolean;
  /** 以不可变方式更新 board；默认 300ms 防抖写盘，immediate 时立即写盘 */
  commit: (updater: (prev: Board) => Board, opts?: { immediate?: boolean }) => void;
  /** 立即把未落盘的 board 写入后端，并等待完成；返回是否成功 */
  flush: () => Promise<boolean>;
  /** 从后端重新读取 board（用于合并/数据目录切换等后端已改写的场景） */
  reload: () => Promise<void>;
}

/**
 * 脑图状态：加载指定分组的 board（group 为 null 表示未分组）、与组内便签列表对齐、
 * 防抖保存、订阅后端 board-changed。调用方用 `key={group}` 让切换分组时整块重挂载，
 * 本 hook 在这一个分组的生命周期内固定使用同一个 group。
 */
export function useBoardState(
  notes: NoteMeta[],
  notesReady: boolean,
  group: string | null,
  onError: (message: string) => void,
): BoardStateApi {
  const [board, setBoard] = useState<Board | null>(null);
  const [loaded, setLoaded] = useState(false);
  const boardRef = useRef<Board | null>(null);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const groupRef = useRef(group);
  groupRef.current = group;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const loadedRef = useRef(false);
  const pendingRef = useRef<Promise<unknown> | null>(null);
  const notesReadyRef = useRef(notesReady);
  notesReadyRef.current = notesReady;

  const cancelTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    cancelTimer();
    const current = boardRef.current;
    if (!current || !dirtyRef.current) {
      if (pendingRef.current) await pendingRef.current;
      return !dirtyRef.current;
    }
    dirtyRef.current = false;
    const snapshot = current;
    const task = boardSave(snapshot, BOARD_SOURCE, groupRef.current)
      .then((cleaned) => {
        // 后端 sanitize 后的结果若与本地不同（例如刚删除了便签），同步回来
        if (boardRef.current === snapshot) {
          boardRef.current = cleaned;
          setBoard(cleaned);
        }
      })
      .catch((err) => {
        dirtyRef.current = true;
        onErrorRef.current(errorMessage(err));
        return false;
      })
      .finally(() => {
        if (pendingRef.current === task) pendingRef.current = null;
      });
    pendingRef.current = task;
    return (await task) !== false;
  }, [cancelTimer]);

  const scheduleSave = useCallback(() => {
    cancelTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flush();
    }, SAVE_DELAY);
  }, [cancelTimer, flush]);

  const commit = useCallback(
    (updater: (prev: Board) => Board, opts?: { immediate?: boolean }) => {
      const prev = boardRef.current;
      if (!prev) return;
      const next = updater(prev);
      if (next === prev) return;
      boardRef.current = next;
      setBoard(next);
      dirtyRef.current = true;
      if (opts?.immediate) void flush();
      else scheduleSave();
    },
    [flush, scheduleSave],
  );

  const reload = useCallback(async () => {
    try {
      const fresh = await boardGet(groupRef.current);
      const synced = notesReadyRef.current
        ? syncBoardWithNotes(fresh, notesRef.current.map((n) => n.id))
        : { board: fresh, changed: false };
      boardRef.current = synced.board;
      setBoard(synced.board);
      if (synced.changed) {
        dirtyRef.current = true;
        void flush();
      }
    } catch (err) {
      onErrorRef.current(errorMessage(err));
    }
  }, [flush]);

  // 首次加载 + 订阅后端广播（桌面磁贴钉选、迷你树折叠、删除便签等）
  useEffect(() => {
    let cancelled = false;
    const currentGroup = group;
    void (async () => {
      try {
        const raw = await boardGet(currentGroup);
        if (cancelled) return;
        const synced = notesReadyRef.current
          ? syncBoardWithNotes(raw, notesRef.current.map((n) => n.id))
          : { board: raw, changed: false };
        boardRef.current = synced.board;
        setBoard(synced.board);
        loadedRef.current = true;
        setLoaded(true);
        if (synced.changed) {
          dirtyRef.current = true;
          void flush();
        }
      } catch (err) {
        if (!cancelled) onErrorRef.current(errorMessage(err));
      }
    })();
    let unlisten: (() => void) | undefined;
    void subscribeBoardChanged((source) => {
      if (source === BOARD_SOURCE || cancelled) return;
      // 其他来源已改写 board（桌面磁贴/迷你树/删除/合并/数据目录切换）：先落盘本地改动再重读
      void flush().then(() => {
        if (!cancelled) void reload();
      });
    })
      .then((off) => {
        if (cancelled) off();
        else unlisten = off;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
      cancelTimer();
      if (dirtyRef.current && boardRef.current) {
        void boardSave(boardRef.current, BOARD_SOURCE, currentGroup).catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 组内便签列表就绪/变化（新建/删除/外部更新）时对齐节点；列表未就绪时不做任何删除推断
  useEffect(() => {
    if (!loadedRef.current || !notesReady) return;
    const prev = boardRef.current;
    if (!prev) return;
    const synced = syncBoardWithNotes(prev, notes.map((n) => n.id));
    if (synced.changed) commit(() => synced.board);
  }, [notes, notesReady, commit]);

  return { board, loaded, commit, flush, reload };
}
