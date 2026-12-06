import { create } from "zustand";
import type { CallMethod } from "../types/models";

/** 按接口保存的未发送草稿（仅内存，退出应用即丢弃）。 */
export type DraftPatch = {
  args: Record<string, unknown>;
  /** JSON 模式下的原文（含非法 JSON） */
  jsonText?: string;
  /** 是否停留在 JSON 模式 */
  jsonMode?: boolean;
};

type DraftEntry = DraftPatch & { updatedAt: number };

interface DraftState {
  drafts: Record<string, DraftEntry>;
  save: (key: string, draft: DraftPatch) => void;
  get: (key: string) => DraftPatch | null;
  clear: (key: string) => void;
  clearAll: () => void;
}

function normalizeArgs(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

/** args 里只有 undefined 值也算空 */
function hasMeaningfulArgs(args: Record<string, unknown>): boolean {
  return Object.values(args).some((value) => value !== undefined);
}

/** 空对象文本按空处理；非法原文是半成品，必须保留 */
function isEmptyJsonText(text: string | undefined): boolean {
  if (text === undefined) return true;
  if (text.trim() === "") return true;
  try {
    const parsed = JSON.parse(text) as unknown;
    return (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length === 0
    );
  } catch {
    return false;
  }
}

function isEmptyDraft(draft: DraftPatch): boolean {
  return !hasMeaningfulArgs(draft.args) && isEmptyJsonText(draft.jsonText);
}

export const useDraftStore = create<DraftState>((set, get) => ({
  drafts: {},
  save: (key, draft) => {
    if (isEmptyDraft(draft)) {
      set((state) => {
        if (!(key in state.drafts)) return state;
        const next = { ...state.drafts };
        delete next[key];
        return { drafts: next };
      });
      return;
    }
    set((state) => ({
      drafts: {
        ...state.drafts,
        [key]: {
          args: { ...draft.args },
          jsonText: draft.jsonText,
          jsonMode: draft.jsonMode,
          updatedAt: Date.now(),
        },
      },
    }));
  },
  get: (key) => {
    const entry = get().drafts[key];
    if (!entry) return null;
    return {
      args: normalizeArgs(entry.args),
      jsonText: entry.jsonText,
      jsonMode: entry.jsonMode,
    };
  },
  clear: (key) =>
    set((state) => {
      if (!(key in state.drafts)) return state;
      const next = { ...state.drafts };
      delete next[key];
      return { drafts: next };
    }),
  clearAll: () => set({ drafts: {} }),
}));

/** 草稿键：server + method + target。 */
export function draftKey(
  serverId: string,
  method: CallMethod,
  target: string,
): string {
  return `${serverId}:${method}:${target}`;
}
