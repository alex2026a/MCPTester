import { beforeEach, describe, expect, it } from "vitest";
import {
  pickGenerationSuiteId,
  readLastGenerationSuiteId,
  rememberGenerationSuiteId,
} from "./generationSuite";
import type { TestSuiteSummary } from "../types/testing";

function suite(
  id: string,
  lastRunAt: string | null,
  serverId = "srv-1",
): TestSuiteSummary {
  return {
    id,
    name: `套件 ${id}`,
    server_id: serverId,
    server_name: "Mock Server",
    case_count: 0,
    enabled_count: 0,
    baseline_run_id: null,
    last_run_at: lastRunAt,
    last_run_status: null,
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("generationSuite", () => {
  it("优先使用该服务器上次选择且仍存在的套件", () => {
    rememberGenerationSuiteId("srv-1", "s3");
    const suites = [
      suite("s1", "2026-12-25T00:00:00Z"),
      suite("s2", "2026-12-26T00:00:00Z"),
      suite("s3", "2026-12-20T00:00:00Z"),
    ];
    expect(readLastGenerationSuiteId("srv-1")).toBe("s3");
    expect(pickGenerationSuiteId(suites, "srv-1")).toBe("s3");
  });

  it("记忆的套件已被删除时回退到最近运行的套件", () => {
    rememberGenerationSuiteId("srv-1", "deleted");
    const suites = [
      suite("s1", null),
      suite("s2", "2026-12-25T12:00:00Z"),
      suite("s3", "2026-12-26T08:00:00Z"),
    ];
    expect(pickGenerationSuiteId(suites, "srv-1")).toBe("s3");
  });

  it("没有运行记录时回退到列表第一个套件", () => {
    const suites = [suite("s1", null), suite("s2", null)];
    expect(pickGenerationSuiteId(suites, "srv-1")).toBe("s1");
  });

  it("按服务器隔离记忆并按服务器默认选择", () => {
    rememberGenerationSuiteId("srv-1", "s2");
    const suites = [suite("s1", null), suite("s2", null)];
    expect(pickGenerationSuiteId(suites, "srv-1")).toBe("s2");
    expect(pickGenerationSuiteId(suites, "srv-2")).toBe("s1");
  });

  it("空列表返回空字符串，损坏缓存可安全回退", () => {
    expect(pickGenerationSuiteId([], "srv-1")).toBe("");
    localStorage.setItem(
      "mcptester.generation.lastSuiteByServer",
      "{not-json",
    );
    expect(readLastGenerationSuiteId("srv-1")).toBeNull();
    expect(pickGenerationSuiteId([suite("s1", null)], "srv-1")).toBe("s1");
  });
});
