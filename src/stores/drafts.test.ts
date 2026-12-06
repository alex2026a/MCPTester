import { beforeEach, describe, expect, it } from "vitest";
import { draftKey, useDraftStore } from "./drafts";

beforeEach(() => {
  useDraftStore.getState().clearAll();
});

describe("drafts", () => {
  it("save/get 返回副本，空对象删除 key", () => {
    const key = draftKey("srv-1", "tools_call", "echo");
    useDraftStore.getState().save(key, { args: { text: "hello" } });
    expect(useDraftStore.getState().get(key)).toEqual({
      args: { text: "hello" },
      jsonText: undefined,
      jsonMode: undefined,
    });

    const copy = useDraftStore.getState().get(key);
    if (copy) copy.args.text = "changed";
    expect(useDraftStore.getState().get(key)?.args).toEqual({ text: "hello" });

    useDraftStore.getState().save(key, { args: {} });
    expect(useDraftStore.getState().get(key)).toBeNull();
  });

  it("保留 jsonText / jsonMode", () => {
    const key = draftKey("srv-1", "tools_call", "echo");
    useDraftStore.getState().save(key, {
      args: { text: "hello" },
      jsonText: '{"text":"hello"}',
      jsonMode: true,
    });
    expect(useDraftStore.getState().get(key)).toEqual({
      args: { text: "hello" },
      jsonText: '{"text":"hello"}',
      jsonMode: true,
    });
  });

  it("非法原文保留，空对象文本删除", () => {
    const key = draftKey("srv-1", "tools_call", "echo");
    useDraftStore.getState().save(key, { args: {}, jsonText: "{" });
    expect(useDraftStore.getState().get(key)?.jsonText).toBe("{");

    for (const text of ["{}", "{ }", "{\n}"]) {
      useDraftStore.getState().save(key, { args: {}, jsonText: text });
      expect(useDraftStore.getState().get(key)).toBeNull();
    }
  });

  it("args 只有 undefined 时按空处理", () => {
    const key = draftKey("srv-1", "tools_call", "echo");
    useDraftStore.getState().save(key, {
      args: { text: undefined },
      jsonText: "{}",
    });
    expect(useDraftStore.getState().get(key)).toBeNull();
  });

  it("缺失 args 归一化为空对象", () => {
    const key = draftKey("srv-1", "tools_call", "echo");
    useDraftStore.setState({
      drafts: {
        [key]: {
          args: undefined as unknown as Record<string, unknown>,
          jsonText: '{"a":1}',
          jsonMode: true,
          updatedAt: 1,
        },
      },
    });
    expect(useDraftStore.getState().get(key)).toEqual({
      args: {},
      jsonText: '{"a":1}',
      jsonMode: true,
    });
  });

  it("clear/clearAll 清理草稿", () => {
    const first = draftKey("srv-1", "tools_call", "echo");
    const second = draftKey("srv-1", "prompts_get", "greet");
    useDraftStore.getState().save(first, { args: { text: "a" } });
    useDraftStore.getState().save(second, { args: { who: "b" } });

    useDraftStore.getState().clear(first);
    expect(useDraftStore.getState().get(first)).toBeNull();
    expect(useDraftStore.getState().get(second)?.args).toEqual({ who: "b" });

    useDraftStore.getState().clearAll();
    expect(useDraftStore.getState().get(second)).toBeNull();
  });
});
