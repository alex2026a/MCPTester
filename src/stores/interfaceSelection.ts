import { create } from "zustand";
import type { InterfaceCategory } from "../types/models";

interface InterfaceSelectionState {
  /** serverId -> category -> 最后打开的接口 key */
  lastOpened: Record<
    string,
    Partial<Record<InterfaceCategory, string>>
  >;
  remember: (serverId: string, category: InterfaceCategory, key: string) => void;
  get: (serverId: string, category: InterfaceCategory) => string | null;
  clearServer: (serverId: string) => void;
  clearAll: () => void;
}

/** 会话内“上次打开的接口”；不持久化，重启后为空。 */
export const useInterfaceSelectionStore = create<InterfaceSelectionState>(
  (set, get) => ({
    lastOpened: {},
    remember: (serverId, category, key) =>
      set((state) => ({
        lastOpened: {
          ...state.lastOpened,
          [serverId]: {
            ...state.lastOpened[serverId],
            [category]: key,
          },
        },
      })),
    get: (serverId, category) =>
      get().lastOpened[serverId]?.[category] ?? null,
    clearServer: (serverId) =>
      set((state) => {
        if (!(serverId in state.lastOpened)) return state;
        const next = { ...state.lastOpened };
        delete next[serverId];
        return { lastOpened: next };
      }),
    clearAll: () => set({ lastOpened: {} }),
  }),
);
