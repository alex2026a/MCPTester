import { beforeEach, describe, expect, it } from "vitest";
import { useInterfaceSelectionStore } from "./interfaceSelection";

describe("interfaceSelection", () => {
  beforeEach(() => {
    useInterfaceSelectionStore.getState().clearAll();
  });

  it("按服务器和分类隔离", () => {
    const store = useInterfaceSelectionStore.getState();
    store.remember("s1", "tools", "echo");
    store.remember("s1", "prompts", "greet");
    store.remember("s2", "tools", "other");

    expect(store.get("s1", "tools")).toBe("echo");
    expect(store.get("s1", "prompts")).toBe("greet");
    expect(store.get("s2", "tools")).toBe("other");
    expect(store.get("s2", "prompts")).toBeNull();
  });

  it("覆盖同一分类的最后选择", () => {
    const store = useInterfaceSelectionStore.getState();
    store.remember("s1", "tools", "first");
    store.remember("s1", "tools", "second");
    expect(store.get("s1", "tools")).toBe("second");
  });

  it("clearServer 只删除目标服务器，clearAll 清空", () => {
    const store = useInterfaceSelectionStore.getState();
    store.remember("cfg:remote", "tools", "a");
    store.remember("cfg", "tools", "b");

    store.clearServer("cfg");
    expect(store.get("cfg", "tools")).toBeNull();
    expect(store.get("cfg:remote", "tools")).toBe("a");

    store.clearAll();
    expect(store.get("cfg:remote", "tools")).toBeNull();
  });
});
