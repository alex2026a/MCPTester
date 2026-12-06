import { translate } from "../i18n";
import type { MessageKey } from "../i18n/types";
import type { ServerSummary } from "../types/models";

/** 服务器选择列表的状态分组键 */
export type ServerGroupKey =
  "connected" | "connecting" | "disconnected" | "error" | "disabled";

export interface ServerGroup {
  key: ServerGroupKey;
  label: string;
  servers: ServerSummary[];
}

export interface ServerStatusMeta {
  group: ServerGroupKey;
  /** 选项文本前缀（单色字形，避免依赖 emoji 颜色） */
  glyph: string;
  /** 状态名 */
  label: string;
  /** 分组标题已表达状态时仍需补充的细节（如“降级”） */
  suffix: string | null;
}

const GROUP_LABEL: Record<ServerGroupKey, MessageKey> = {
  connected: "servers.status.ready",
  connecting: "servers.status.connecting",
  disconnected: "servers.status.disconnected",
  error: "servers.status.error",
  disabled: "servers.status.disabled",
};

const GROUP_ORDER: ServerGroupKey[] = [
  "connected",
  "connecting",
  "disconnected",
  "error",
  "disabled",
];

/** 服务器所属状态分组（已停用优先于连接状态） */
export function serverGroupKey(server: ServerSummary): ServerGroupKey {
  if (!server.enabled) return "disabled";
  switch (server.state.state) {
    case "ready":
    case "degraded":
      return "connected";
    case "connecting":
      return "connecting";
    case "disconnected":
      return "disconnected";
    case "lost":
    case "error":
      return "error";
    default:
      return "error";
  }
}

/** 选项展示元信息（调用方需订阅 useT，语言切换时重算） */
export function serverStatusMeta(server: ServerSummary): ServerStatusMeta {
  if (!server.enabled) {
    return {
      group: "disabled",
      glyph: "×",
      label: translate("servers.status.disabled"),
      suffix: translate("servers.status.disabled"),
    };
  }
  switch (server.state.state) {
    case "ready":
      return {
        group: "connected",
        glyph: "●",
        label: translate("servers.status.ready"),
        suffix: null,
      };
    case "degraded":
      return {
        group: "connected",
        glyph: "◐",
        label: translate("servers.status.degraded"),
        suffix: translate("servers.status.degraded"),
      };
    case "connecting":
      return {
        group: "connecting",
        glyph: "◌",
        label: translate("servers.status.connecting"),
        suffix: null,
      };
    case "disconnected":
      return {
        group: "disconnected",
        glyph: "○",
        label: translate("servers.status.disconnected"),
        suffix: null,
      };
    case "lost":
      return {
        group: "error",
        glyph: "!",
        label: translate("servers.status.lost"),
        suffix: translate("servers.status.lost"),
      };
    case "error":
      return {
        group: "error",
        glyph: "!",
        label: translate("servers.status.error"),
        suffix: translate("servers.status.error"),
      };
    default:
      return {
        group: "error",
        glyph: "!",
        label: translate("servers.status.error"),
        suffix: translate("servers.status.error"),
      };
  }
}

/**
 * 选项文本：状态字形前置。
 *
 * 分组模式下组标题已经表达大类状态，只有需要补充细节时才追加括号；
 * 不分组模式（如历史筛选）追加完整状态名。
 */
export function serverOptionLabel(
  server: ServerSummary,
  grouped: boolean,
): string {
  const meta = serverStatusMeta(server);
  const suffix = meta.suffix ?? (grouped ? "" : meta.label);
  const suffixText = suffix
    ? translate("servers.optionSuffix", { suffix })
    : "";
  return `${meta.glyph} ${server.name}${suffixText}`;
}

/** 按状态分组；组内保持传入顺序（即后端的 sort_order） */
export function groupServers(servers: ServerSummary[]): ServerGroup[] {
  return GROUP_ORDER.map((key) => ({
    key,
    label: translate(GROUP_LABEL[key]),
    servers: servers.filter((server) => serverGroupKey(server) === key),
  })).filter((group) => group.servers.length > 0);
}

/** 默认服务器：显式首选 > 第一个可用（ready）> 第一个 */
export function pickDefaultServerId(
  servers: ServerSummary[],
  preferredId?: string | null,
): string {
  if (preferredId && servers.some((server) => server.id === preferredId)) {
    return preferredId;
  }
  const ready = servers.find(
    (server) => server.enabled && server.state.state === "ready",
  );
  return ready?.id ?? servers[0]?.id ?? "";
}

/** 移动数组元素；`to` 是移除源元素后的目标下标 */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    from >= items.length ||
    to < 0 ||
    to >= items.length
  ) {
    return items;
  }
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
