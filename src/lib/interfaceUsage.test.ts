import { describe, expect, it } from "vitest";
import {
  buildInterfaceGroups,
  clampRecentLimit,
  setUsagePinned,
  upsertUsageUsed,
  type InterfaceGroups,
} from "./interfaceUsage";
import type { InterfaceEntry } from "./interfaceSearch";
import type { InterfaceUsage } from "../types/models";

function entry(key: string): InterfaceEntry {
  return {
    key,
    title: key,
    subtitle: "",
    nameText: key,
    content: [],
  };
}

function usage(
  key: string,
  options: {
    lastUsedAt?: string | null;
    pinnedAt?: string | null;
    useCount?: number;
    category?: InterfaceUsage["category"];
  } = {},
): InterfaceUsage {
  return {
    server_id: "s1",
    category: options.category ?? "tools",
    interface_key: key,
    last_used_at: options.lastUsedAt ?? null,
    use_count: options.useCount ?? 0,
    pinned_at: options.pinnedAt ?? null,
  };
}

function keys(group: InterfaceGroups): {
  pinned: string[];
  recent: string[];
  others: string[];
} {
  return {
    pinned: group.pinned.map((item) => item.key),
    recent: group.recent.map((item) => item.key),
    others: group.others.map((item) => item.key),
  };
}

describe("clampRecentLimit", () => {
  it("规整为 0–50 的整数", () => {
    expect(clampRecentLimit(-1)).toBe(0);
    expect(clampRecentLimit(0)).toBe(0);
    expect(clampRecentLimit(3.9)).toBe(3);
    expect(clampRecentLimit(50)).toBe(50);
    expect(clampRecentLimit(51)).toBe(50);
    expect(clampRecentLimit(Number.NaN)).toBe(0);
    expect(clampRecentLimit(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("buildInterfaceGroups", () => {
  it("收藏优先、最近倒序、其他保持原顺序，并三层去重", () => {
    const entries = ["a", "b", "c", "d", "e"].map(entry);
    const groups = buildInterfaceGroups(
      entries,
      [
        usage("a", { lastUsedAt: "2026-11-21T10:00:03.000Z" }),
        usage("b", { lastUsedAt: "2026-11-21T10:00:01.000Z" }),
        usage("c", { pinnedAt: "2026-11-21T09:00:00.000Z" }),
        usage("d", { lastUsedAt: "2026-11-21T10:00:04.000Z" }),
      ],
      "tools",
      2,
    );

    expect(keys(groups)).toEqual({
      pinned: ["c"],
      recent: ["d", "a"],
      others: ["b", "e"],
    });
  });

  it("收藏按 pinned_at 升序，不受 entries 顺序影响", () => {
    const entries = ["a", "b", "c"].map(entry);
    const groups = buildInterfaceGroups(
      entries,
      [
        usage("a", { pinnedAt: "2026-11-21T12:00:00.000Z" }),
        usage("b", { pinnedAt: "2026-11-21T10:00:00.000Z" }),
        usage("c", { pinnedAt: "2026-11-21T11:00:00.000Z" }),
      ],
      "tools",
      10,
    );

    expect(groups.pinned.map((item) => item.key)).toEqual(["b", "c", "a"]);
  });

  it("limit 为 0 时最近使用为空，其余进入其他", () => {
    const entries = ["a", "b"].map(entry);
    const groups = buildInterfaceGroups(
      entries,
      [usage("a", { lastUsedAt: "2026-11-21T10:00:00.000Z" })],
      "tools",
      0,
    );

    expect(keys(groups)).toEqual({
      pinned: [],
      recent: [],
      others: ["a", "b"],
    });
  });

  it("忽略 stale key 和其他分类", () => {
    const entries = [entry("a")];
    const groups = buildInterfaceGroups(
      entries,
      [
        usage("missing", { lastUsedAt: "2026-11-21T10:00:00.000Z" }),
        usage("a", {
          lastUsedAt: "2026-11-21T10:00:00.000Z",
          category: "prompts",
        }),
      ],
      "tools",
      10,
    );

    expect(keys(groups)).toEqual({
      pinned: [],
      recent: [],
      others: ["a"],
    });
  });

  it("不修改输入数组", () => {
    const entries = ["a", "b"].map(entry);
    const source = [usage("a", { lastUsedAt: "2026-11-21T10:00:00.000Z" })];
    const entriesSnapshot = [...entries];
    const usageSnapshot = [...source];

    buildInterfaceGroups(entries, source, "tools", 10);

    expect(entries).toEqual(entriesSnapshot);
    expect(source).toEqual(usageSnapshot);
  });
});

describe("upsertUsageUsed", () => {
  it("新记录插入，已有记录累加次数并保留收藏", () => {
    const before = [usage("a", { pinnedAt: "2026-11-21T09:00:00.000Z" })];
    const after = upsertUsageUsed(
      before,
      "s1",
      "tools",
      "a",
      "2026-11-21T10:00:00.000Z",
    );

    expect(after).toHaveLength(1);
    expect(after[0].use_count).toBe(1);
    expect(after[0].last_used_at).toBe("2026-11-21T10:00:00.000Z");
    expect(after[0].pinned_at).toBe("2026-11-21T09:00:00.000Z");

    const added = upsertUsageUsed(
      after,
      "s1",
      "tools",
      "b",
      "2026-11-21T10:00:01.000Z",
    );
    expect(added).toHaveLength(2);
    expect(added[1]).toMatchObject({
      interface_key: "b",
      use_count: 1,
      last_used_at: "2026-11-21T10:00:01.000Z",
    });
  });

  it("按 server/category/key 隔离", () => {
    const before = [usage("a", { useCount: 5 })];
    const after = upsertUsageUsed(
      before,
      "s2",
      "tools",
      "a",
      "2026-11-21T10:00:00.000Z",
    );
    expect(after).toHaveLength(2);
    expect(after[0].use_count).toBe(5);
  });
});

describe("setUsagePinned", () => {
  it("收藏新记录与已有记录", () => {
    const added = setUsagePinned(
      [],
      "s1",
      "tools",
      "a",
      true,
      "2026-11-21T10:00:00.000Z",
    );
    expect(added[0]).toMatchObject({
      interface_key: "a",
      pinned_at: "2026-11-21T10:00:00.000Z",
      use_count: 0,
    });

    const updated = setUsagePinned(
      [usage("a", { useCount: 2 })],
      "s1",
      "tools",
      "a",
      true,
      "2026-11-21T10:00:00.000Z",
    );
    expect(updated[0].pinned_at).toBe("2026-11-21T10:00:00.000Z");
    expect(updated[0].use_count).toBe(2);
  });

  it("取消收藏时保留使用记录，无使用记录则移除", () => {
    const withUsage = setUsagePinned(
      [usage("a", { lastUsedAt: "2026-11-21T09:00:00.000Z", pinnedAt: "x" })],
      "s1",
      "tools",
      "a",
      false,
      "2026-11-21T10:00:00.000Z",
    );
    expect(withUsage).toHaveLength(1);
    expect(withUsage[0].pinned_at).toBeNull();

    const pinnedOnly = setUsagePinned(
      [usage("a", { pinnedAt: "x" })],
      "s1",
      "tools",
      "a",
      false,
      "2026-11-21T10:00:00.000Z",
    );
    expect(pinnedOnly).toHaveLength(0);
  });
});
