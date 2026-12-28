import type { TestSuiteSummary } from "../types/testing";

const STORAGE_KEY = "mcptester.generation.lastSuiteByServer";

function readStore(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (typeof value === "string") result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

export function readLastGenerationSuiteId(serverId: string): string | null {
  return readStore()[serverId] ?? null;
}

export function rememberGenerationSuiteId(
  serverId: string,
  suiteId: string,
): void {
  if (typeof localStorage === "undefined") return;
  try {
    const store = readStore();
    store[serverId] = suiteId;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // localStorage 不可用时忽略，不影响本次弹窗内已选套件
  }
}

function lastRunTimestamp(suite: TestSuiteSummary): number {
  if (!suite.last_run_at) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(suite.last_run_at);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/**
 * 默认保存套件策略：
 * 1. 该服务器上次选择（且仍存在）的套件；
 * 2. 否则最近运行过的套件（last_run_at 最新）；
 * 3. 否则列表第一个套件。
 */
export function pickGenerationSuiteId(
  suites: TestSuiteSummary[],
  serverId: string,
): string {
  if (suites.length === 0) return "";
  const remembered = readLastGenerationSuiteId(serverId);
  if (remembered && suites.some((suite) => suite.id === remembered)) {
    return remembered;
  }
  let latest: TestSuiteSummary | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const suite of suites) {
    const time = lastRunTimestamp(suite);
    if (time > latestTime) {
      latest = suite;
      latestTime = time;
    }
  }
  return latest?.id ?? suites[0].id;
}
