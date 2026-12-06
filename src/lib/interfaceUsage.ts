import type { InterfaceCategory, InterfaceUsage } from "../types/models";
import type { InterfaceEntry } from "./interfaceSearch";

/** 最近使用条数上限，与后端 settings clamp 保持一致 */
export const MAX_RECENT_LIMIT = 50;

export interface InterfaceGroups {
  pinned: InterfaceEntry[];
  recent: InterfaceEntry[];
  others: InterfaceEntry[];
}

/** 把任意输入规整为 0–50 的整数；NaN/Infinity 按 0 */
export function clampRecentLimit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_RECENT_LIMIT, Math.trunc(value)));
}

/**
 * 按当前分类把接口条目分成收藏、最近使用、其他三组。
 *
 * - 收藏优先，按 pinned_at 升序；
 * - 最近使用排除收藏，按 last_used_at 倒序，截取 limit 条；
 * - 其他保持 entries 原顺序；
 * - stale key（usage 有但当前快照没有）直接忽略。
 */
export function buildInterfaceGroups(
  entries: InterfaceEntry[],
  usage: InterfaceUsage[],
  category: InterfaceCategory,
  recentLimit: number,
): InterfaceGroups {
  const usageByKey = new Map<string, InterfaceUsage>();
  for (const item of usage) {
    if (item.category === category) usageByKey.set(item.interface_key, item);
  }

  const entryOrder = new Map<string, number>();
  entries.forEach((entry, index) => entryOrder.set(entry.key, index));

  const pinned: InterfaceEntry[] = [];
  const recentCandidates: InterfaceEntry[] = [];
  for (const entry of entries) {
    const item = usageByKey.get(entry.key);
    if (item?.pinned_at) pinned.push(entry);
    else if (item?.last_used_at) recentCandidates.push(entry);
  }

  pinned.sort((left, right) => {
    const leftAt = usageByKey.get(left.key)?.pinned_at ?? "";
    const rightAt = usageByKey.get(right.key)?.pinned_at ?? "";
    const byTime = leftAt.localeCompare(rightAt);
    if (byTime !== 0) return byTime;
    return (entryOrder.get(left.key) ?? 0) - (entryOrder.get(right.key) ?? 0);
  });

  recentCandidates.sort((left, right) => {
    const leftAt = usageByKey.get(left.key)?.last_used_at ?? "";
    const rightAt = usageByKey.get(right.key)?.last_used_at ?? "";
    const byTime = rightAt.localeCompare(leftAt);
    if (byTime !== 0) return byTime;
    return (entryOrder.get(left.key) ?? 0) - (entryOrder.get(right.key) ?? 0);
  });

  const recent = recentCandidates.slice(0, clampRecentLimit(recentLimit));
  const pinnedKeys = new Set(pinned.map((entry) => entry.key));
  const recentKeys = new Set(recent.map((entry) => entry.key));
  const others = entries.filter(
    (entry) => !pinnedKeys.has(entry.key) && !recentKeys.has(entry.key),
  );

  return { pinned, recent, others };
}

/** 记录一次使用：不存在则插入，存在则更新时间并累加次数 */
export function upsertUsageUsed(
  usage: InterfaceUsage[],
  serverId: string,
  category: InterfaceCategory,
  key: string,
  at: string,
): InterfaceUsage[] {
  const index = usage.findIndex(
    (item) =>
      item.server_id === serverId &&
      item.category === category &&
      item.interface_key === key,
  );
  if (index < 0) {
    return [
      ...usage,
      {
        server_id: serverId,
        category,
        interface_key: key,
        last_used_at: at,
        use_count: 1,
        pinned_at: null,
      },
    ];
  }
  return usage.map((item, current) =>
    current === index
      ? { ...item, last_used_at: at, use_count: item.use_count + 1 }
      : item,
  );
}

/**
 * 收藏/取消收藏。
 *
 * 取消后若该行没有任何使用记录则移除；仍有使用记录时只清空 pinned_at，
 * 让它回到最近使用/其他分组。
 */
export function setUsagePinned(
  usage: InterfaceUsage[],
  serverId: string,
  category: InterfaceCategory,
  key: string,
  pinned: boolean,
  at: string,
): InterfaceUsage[] {
  const index = usage.findIndex(
    (item) =>
      item.server_id === serverId &&
      item.category === category &&
      item.interface_key === key,
  );

  if (pinned) {
    if (index < 0) {
      return [
        ...usage,
        {
          server_id: serverId,
          category,
          interface_key: key,
          last_used_at: null,
          use_count: 0,
          pinned_at: at,
        },
      ];
    }
    return usage.map((item, current) =>
      current === index ? { ...item, pinned_at: at } : item,
    );
  }

  if (index < 0) return usage;
  const next: InterfaceUsage[] = [];
  usage.forEach((item, current) => {
    if (current !== index) {
      next.push(item);
      return;
    }
    const unpinned = { ...item, pinned_at: null };
    if (unpinned.last_used_at) next.push(unpinned);
  });
  return next;
}
