import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Group } from "../../types";

export function listGroups(): Promise<Group[]> {
  return invoke("groups_list");
}

export function createGroup(name: string): Promise<Group> {
  return invoke("groups_create", { name });
}

export function renameGroup(id: string, name: string): Promise<Group> {
  return invoke("groups_rename", { id, name });
}

/** 删除分组：组内便签自动移回未分组。 */
export function deleteGroup(id: string): Promise<void> {
  return invoke("groups_delete", { id });
}

/** 订阅分组列表变化事件，返回取消函数。 */
export async function subscribeGroupsChanged(handler: () => void): Promise<() => void> {
  return listen("groups-changed", () => handler());
}
