import { invoke } from "@tauri-apps/api/core";
import type { InterfaceCategory, InterfaceUsage } from "../types/models";

export type InterfaceUsageEvent = "used";

/** 读取服务器的全部接口使用记录 */
export function listInterfaceUsage(serverId: string): Promise<InterfaceUsage[]> {
  return invoke<InterfaceUsage[]>("list_interface_usage", { serverId });
}

/** 记录一次手工调用 */
export function recordInterfaceUsage(input: {
  serverId: string;
  category: InterfaceCategory;
  key: string;
  event: InterfaceUsageEvent;
}): Promise<void> {
  return invoke<void>("record_interface_usage", input);
}

/** 收藏/取消收藏 */
export function setInterfacePinned(input: {
  serverId: string;
  category: InterfaceCategory;
  key: string;
  pinned: boolean;
}): Promise<void> {
  return invoke<void>("set_interface_pinned", input);
}

/** 清空最近使用；serverId = null 表示所有服务器 */
export function clearInterfaceUsage(serverId: string | null): Promise<number> {
  return invoke<number>("clear_interface_usage", { serverId });
}
