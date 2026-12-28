import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EmptyState } from "../components/EmptyState";
import { EventPanel } from "../components/EventPanel";
import { ExportPreviewDialog } from "../components/ExportPreviewDialog";
import { GenerationDialog } from "../components/testing/GenerationDialog";
import { JsonViewer } from "../components/JsonViewer";
import {
  RecentParamsButton,
  type RecentParamsContext,
} from "../components/RecentParamsButton";
import { InterfaceListItem } from "../components/InterfaceListItem";
import { ParamHistoryInput } from "../components/ParamHistoryInput";
import { PaneDivider } from "../components/PaneDivider";
import {
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
} from "../lib/paneSplit";
import { PinButton } from "../components/PinButton";
import { ResultViewer } from "../components/ResultViewer";
import {
  SchemaForm,
  type SchemaFormHandle,
  type SchemaFormSnapshot,
} from "../components/SchemaForm";
import { ServerSelect } from "../components/ServerSelect";
import { ServerStatusActions } from "../components/ServerStatusActions";
import { ConnectionBanner } from "../components/ConnectionBanner";
import { useServerReconnect } from "../hooks/useServerReconnect";
import {
  getCapabilities,
  listServers,
  refreshCapabilities,
  exportCapabilityExport,
  previewCapabilityExport,
  type CapabilityExportFormat,
} from "../api/servers";
import { getAppInfo } from "../api/app";
import { callTool, cancelCall, getPrompt, readResource } from "../api/calls";
import {
  listInterfaceUsage,
  recordInterfaceUsage,
  setInterfacePinned,
} from "../api/interfaceUsage";
import { getSettings, updateSettings } from "../api/settings";
import type { Settings } from "../api/settings";
import { listParamHistory } from "../api/history";
import {
  historySuggestions,
  promptHistoryFields,
  schemaHistoryFields,
} from "../lib/paramHistory";
import {
  CALL_METHOD_LABEL,
  extractTemplateVariables,
  matchUriTemplate,
  replayArguments,
  replayTab,
} from "../lib/replay";
import { supportsHeaderParams, toolHeaderParams } from "../lib/headerParams";
import { translate, useT } from "../i18n";
import type { MessageKey } from "../i18n/types";
import {
  buildInterfaceEntries,
  searchInterfaceEntries,
  type SearchScope,
} from "../lib/interfaceSearch";
import {
  buildInterfaceGroups,
  setUsagePinned,
  upsertUsageUsed,
} from "../lib/interfaceUsage";
import { filterKnownTopLevel, normalizeFormLayout } from "../lib/schema";
import type { FormLayout } from "../lib/schema";
import { pickDefaultServerId } from "../lib/serverOrder";
import { draftKey, useDraftStore, type DraftPatch } from "../stores/drafts";
import { useInterfaceSelectionStore } from "../stores/interfaceSelection";
import { useReplayStore } from "../stores/replay";
import { toast } from "../stores/toast";
import { formatDateTime } from "../components/json/format";
import type {
  CallRecord,
  CapabilitySnapshot,
  InterfaceCategory,
  InterfaceUsage,
  RecentCallParam,
} from "../types/models";

type Tab = "tools" | "resources" | "templates" | "prompts";

type ResultContext = {
  serverId: string;
  method: "tools_call" | "resources_read" | "prompts_get";
  view: Tab;
  target: string;
  resolvedTarget?: string;
};

type HistoryNotice =
  | {
      kind: "tool";
      context: RecentParamsContext;
      label: string;
      previousSnapshot: SchemaFormSnapshot | null;
      dropped: number;
      unknown: number;
      disallowsAdditional: boolean;
      empty: boolean;
    }
  | {
      kind: "prompt";
      context: RecentParamsContext;
      label: string;
      previousArgs: Record<string, unknown>;
      dropped: number;
      unknown: number;
      disallowsAdditional: boolean;
      empty: boolean;
    };

const TABS: { key: Tab; labelKey: MessageKey }[] = [
  { key: "tools", labelKey: "explorer.tabTools" },
  { key: "resources", labelKey: "explorer.tabResources" },
  { key: "templates", labelKey: "explorer.tabTemplates" },
  { key: "prompts", labelKey: "explorer.tabPrompts" },
];

function SearchGroupHeader({ label }: { label: string }) {
  return (
    <div className="sticky top-0 z-10 border-b border-slate-100 bg-slate-50 px-3 py-1 text-[11px] font-medium text-slate-500">
      {label}
    </div>
  );
}

function InterfaceGroupHeader({
  label,
  count,
  collapsed,
  onToggle,
}: {
  label: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      className="sticky top-0 z-10 flex w-full items-center gap-1 border-b border-slate-100 bg-slate-50 px-3 py-1 text-left text-[11px] font-medium text-slate-500 hover:bg-slate-100"
      onClick={onToggle}
    >
      <span aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
      <span>{label}</span>
      <span className="ml-auto tabular-nums text-slate-400">{count}</span>
    </button>
  );
}

/** 参数是否为空（用于模板变量必填提示） */
function isBlank(value: string | undefined): boolean {
  return !(value ?? "").trim();
}

/** 分类对应的调用方法；draftKey 的中间参数是 CallMethod，不是分类 */
function draftMethodForTab(
  tab: Tab,
): "tools_call" | "prompts_get" | "resources_read" {
  if (tab === "tools") return "tools_call";
  if (tab === "prompts") return "prompts_get";
  return "resources_read";
}

function viewLabelKey(view: Tab): MessageKey {
  switch (view) {
    case "tools":
      return "explorer.viewTools";
    case "prompts":
      return "explorer.viewPrompts";
    case "templates":
      return "explorer.viewTemplates";
    default:
      return "explorer.viewResources";
  }
}

/** 导出文件名 slug：过滤 Windows 非法字符，截断 40 字符 */
function exportSlug(name: string): string {
  const slug = name
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "server";
}

function exportTimestamp(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .slice(0, 15);
}

/** 接口页：枚举 + 调用台（Tools / Resources / 模板 / Prompts） */
export function Explorer() {
  const { t } = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const servers = useQuery({ queryKey: ["servers"], queryFn: listServers });
  const appInfo = useQuery({ queryKey: ["appInfo"], queryFn: getAppInfo });
  const serverList = servers.data ?? [];
  const replay = useReplayStore((s) => s.replay);
  const setReplay = useReplayStore((s) => s.setReplay);

  // 历史重放：首帧直接用 store 初始化，避免先渲染默认服务器/空选中再跳变
  const [serverId, setServerId] = useState<string>(
    () => replay?.serverId ?? "",
  );
  const [tab, setTab] = useState<Tab>(() =>
    replay ? (replayTab(replay.method) ?? "tools") : "tools",
  );
  const [filter, setFilter] = useState("");
  const [searchScope, setSearchScope] = useState<SearchScope>("name");
  const [selected, setSelected] = useState<string>(() => replay?.target ?? "");
  const [result, setResult] = useState<CallRecord | null>(null);
  const [resultContext, setResultContext] = useState<ResultContext | null>(
    null,
  );
  const [resultCollapsed, setResultCollapsed] = useState(false);
  const [resultMaximized, setResultMaximized] = useState(false);
  const [resultRatio, setResultRatio] = useState(DEFAULT_SPLIT_RATIO);
  const [eventPanelServerId, setEventPanelServerId] = useState<string | null>(
    null,
  );
  const [inFlightId, setInFlightId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [generateTarget, setGenerateTarget] = useState<string | null>(null);
  const [exportFormat, setExportFormat] =
    useState<CapabilityExportFormat>("csv");
  const [includeSchema, setIncludeSchema] = useState(false);
  const [promptArgs, setPromptArgs] = useState<Record<string, unknown>>(() =>
    replay?.method === "prompts_get" ? replayArguments(replay.params) : {},
  );
  const [templateVars, setTemplateVars] = useState<Record<string, string>>({});
  const [toolArgs, setToolArgs] = useState<Record<string, unknown>>(() =>
    replay?.method === "tools_call" ? replayArguments(replay.params) : {},
  );
  const [toolJsonText, setToolJsonText] = useState<string | null>(null);
  const [toolJsonMode, setToolJsonMode] = useState(false);
  const [formNonce, setFormNonce] = useState(0);
  const [toolForceSend, setToolForceSend] = useState(false);
  const [promptSubmitted, setPromptSubmitted] = useState(false);
  const [promptForceSend, setPromptForceSend] = useState(false);
  const [replayBanner, setReplayBanner] = useState<{
    method: CallRecord["method"];
    target: string;
  } | null>(() =>
    replay ? { method: replay.method, target: replay.target } : null,
  );
  const [historyNotice, setHistoryNotice] = useState<HistoryNotice | null>(
    null,
  );
  const [pendingResource, setPendingResource] = useState<string | null>(() =>
    replay?.method === "resources_read" ? replay.target : null,
  );
  const selectedItemRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toolFormRef = useRef<SchemaFormHandle | null>(null);

  const currentServer = serverId
    ? serverList.find((s) => s.id === serverId)
    : serverList.find(
        (s) =>
          s.id ===
          pickDefaultServerId(serverList, appInfo.data?.default_server_id),
      );
  const currentServerId = currentServer?.id;
  const eventPanelOpen =
    Boolean(currentServerId) && eventPanelServerId === currentServerId;
  const missingServer =
    Boolean(serverId) && servers.isSuccess && !currentServer;
  const ready = currentServer?.state.state === "ready";
  const readyHandshake =
    currentServer?.state.state === "ready"
      ? currentServer.state.handshake
      : null;
  const headerParamsEnabled = Boolean(
    currentServer &&
    supportsHeaderParams(
      currentServer.transport,
      readyHandshake?.protocol_version ?? null,
    ),
  );

  const capabilities = useQuery<CapabilitySnapshot>({
    queryKey: ["capabilities", currentServer?.id],
    queryFn: () => getCapabilities(currentServer?.id ?? ""),
    enabled: Boolean(currentServer?.id) && ready,
  });
  const cachedCapabilities = Boolean(
    capabilities.data && capabilities.data.server_id === currentServer?.id,
  );
  const reconnectState = useServerReconnect(currentServer?.id);
  const settings = useQuery({ queryKey: ["settings"], queryFn: getSettings });
  const usage = useQuery({
    queryKey: ["interface-usage", currentServerId],
    queryFn: () => listInterfaceUsage(currentServerId ?? ""),
    enabled: Boolean(currentServerId),
  });
  const recentLimit = settings.data?.explorer_recent_limit ?? 10;
  const usageReady =
    usage.isSuccess && (settings.isSuccess || settings.isError);

  // 重放值已在首帧由 store 初始化；这里清空一次性标记，并把工具/提示词重放写入草稿。
  useEffect(() => {
    if (!replay) return;
    if (replay.method === "tools_call" || replay.method === "prompts_get") {
      useDraftStore
        .getState()
        .save(draftKey(replay.serverId, replay.method, replay.target), {
          args: replayArguments(replay.params),
        });
    }
    setReplay(null);
  }, [replay, setReplay]);

  // 启动配置指定的默认服务器由 currentServer 派生，不写入本地 state，
  // 避免 effect 内同步 setState；用户选择后 serverId 优先生效。

  // resources/read 可能是模板生成的 URI：能力快照到位后再派生具体资源/模板视图
  const resourceReplay = (() => {
    if (!pendingResource || !capabilities.data) return null;
    if (capabilities.data.server_id !== currentServerId) return null;

    const exact = capabilities.data.resources.some(
      (resource) => resource.uri === pendingResource,
    );
    if (exact) {
      return { tab: "resources" as Tab, selected: pendingResource, vars: {} };
    }

    const matched = capabilities.data.resource_templates
      .map((template) => ({
        template,
        vars: matchUriTemplate(template.uri_template, pendingResource),
      }))
      .find((item) => item.vars !== null);

    if (matched?.vars) {
      return {
        tab: "templates" as Tab,
        selected: matched.template.uri_template,
        vars: matched.vars,
      };
    }
    return { tab: "resources" as Tab, selected: pendingResource, vars: {} };
  })();

  const viewTab = resourceReplay?.tab ?? tab;
  const viewSelected = resourceReplay?.selected ?? selected;
  const viewTemplateVars = resourceReplay
    ? { ...resourceReplay.vars, ...templateVars }
    : templateVars;

  // 重放后把左侧选中项滚动到可见区域
  useEffect(() => {
    if (!viewSelected) return;
    selectedItemRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [viewSelected, viewTab, capabilities.data]);

  // Ctrl/Cmd+F 聚焦接口搜索框
  useEffect(() => {
    function handleFindShortcut(event: globalThis.KeyboardEvent) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "f"
      ) {
        return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }

    window.addEventListener("keydown", handleFindShortcut);
    return () => window.removeEventListener("keydown", handleFindShortcut);
  }, []);

  function acceptResult(record: CallRecord, context: ResultContext) {
    setResult(record);
    setResultContext(context);
    setResultCollapsed(eventPanelOpen);
    void queryClient.invalidateQueries({ queryKey: ["recent-params"] });
    void queryClient.invalidateQueries({ queryKey: ["param-history"] });
  }

  /** 手工调用发起时立即更新最近使用缓存；失败/取消也要计入 */
  async function markInterfaceUsed(context: ResultContext) {
    const at = new Date().toISOString();
    const usageKey = ["interface-usage", context.serverId] as const;
    try {
      // 防止挂载时发出的 list_interface_usage 用旧结果覆盖乐观写入
      await queryClient.cancelQueries({ queryKey: usageKey });
      queryClient.setQueryData<InterfaceUsage[]>(usageKey, (current) =>
        upsertUsageUsed(
          current ?? [],
          context.serverId,
          context.view,
          context.target,
          at,
        ),
      );

      void recordInterfaceUsage({
        serverId: context.serverId,
        category: context.view,
        key: context.target,
        event: "used",
      })
        .then(() => {
          // 以 DB 为准重新拉取；不要再本地累加，避免 use_count 双计数
          void queryClient
            .invalidateQueries({ queryKey: usageKey })
            .catch(() => {});
        })
        .catch((error) => {
          console.warn("record interface usage failed", error);
        });
    } catch (error) {
      console.warn("cancel interface usage query failed", error);
    }
  }

  const refresh = useMutation({
    mutationFn: () => refreshCapabilities(currentServer?.id ?? ""),
    onSuccess: (snapshot) => {
      queryClient.setQueryData(["capabilities", currentServer?.id], snapshot);
    },
    onError: (error) =>
      toast.fromError(error, translate("explorer.refreshFailed")),
  });

  const sendTool = useMutation({
    mutationFn: async (payload: {
      name: string;
      args: Record<string, unknown>;
      context: ResultContext;
    }) => {
      await markInterfaceUsed(payload.context);
      const callId = crypto.randomUUID();
      setInFlightId(callId);
      try {
        return await callTool(
          payload.context.serverId,
          callId,
          payload.name,
          payload.args,
        );
      } finally {
        setInFlightId(null);
      }
    },
    onSuccess: (record, payload) => acceptResult(record, payload.context),
    onError: (error) =>
      toast.fromError(error, translate("explorer.callFailed")),
  });

  const readRes = useMutation({
    mutationFn: async (payload: { uri: string; context: ResultContext }) => {
      await markInterfaceUsed(payload.context);
      return readResource(payload.context.serverId, payload.uri);
    },
    onSuccess: (record, payload) => acceptResult(record, payload.context),
    onError: (error) =>
      toast.fromError(error, translate("explorer.readResourceFailed")),
  });

  const fetchPrompt = useMutation({
    mutationFn: async (payload: {
      name: string;
      args: Record<string, unknown>;
      context: ResultContext;
    }) => {
      await markInterfaceUsed(payload.context);
      return getPrompt(payload.context.serverId, payload.name, payload.args);
    },
    onSuccess: (record, payload) => acceptResult(record, payload.context),
    onError: (error) =>
      toast.fromError(error, translate("explorer.fetchPromptFailed")),
  });

  const pin = useMutation({
    mutationFn: (payload: {
      serverId: string;
      category: InterfaceCategory;
      key: string;
      pinned: boolean;
    }) => setInterfacePinned(payload),
    onMutate: async (payload) => {
      const usageKey = ["interface-usage", payload.serverId] as const;
      await queryClient.cancelQueries({ queryKey: usageKey });
      const previous = queryClient.getQueryData<InterfaceUsage[]>(usageKey);
      const at = new Date().toISOString();
      queryClient.setQueryData<InterfaceUsage[]>(usageKey, (current) =>
        setUsagePinned(
          current ?? [],
          payload.serverId,
          payload.category,
          payload.key,
          payload.pinned,
          at,
        ),
      );
      return { previous };
    },
    onError: (error, payload, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(
          ["interface-usage", payload.serverId],
          context.previous,
        );
      } else {
        queryClient.removeQueries({
          queryKey: ["interface-usage", payload.serverId],
        });
      }
      toast.fromError(error, translate("explorer.pinFailed"));
    },
    onSettled: (_data, _error, payload) => {
      void queryClient.invalidateQueries({
        queryKey: ["interface-usage", payload.serverId],
      });
    },
  });

  const updateFormLayout = useMutation({
    mutationFn: async (layout: FormLayout) => {
      const current =
        queryClient.getQueryData<Settings>(["settings"]) ??
        (await getSettings());
      return updateSettings({ ...current, param_form_layout: layout });
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(["settings"], saved);
    },
    onError: (error) =>
      toast.fromError(error, translate("explorer.layoutSaveFailed")),
  });

  function togglePin(
    category: InterfaceCategory,
    key: string,
    pinned: boolean,
  ) {
    if (!currentServer) return;
    pin.mutate({
      serverId: currentServer.id,
      category,
      key,
      pinned,
    });
  }

  const interfaceEntries = useMemo(
    () =>
      capabilities.data
        ? buildInterfaceEntries(capabilities.data, viewTab)
        : [],
    [capabilities.data, viewTab],
  );
  const search = useMemo(
    () => searchInterfaceEntries(interfaceEntries, filter, searchScope),
    [interfaceEntries, filter, searchScope],
  );
  const groups = useMemo(
    () =>
      buildInterfaceGroups(
        interfaceEntries,
        usage.data ?? [],
        viewTab,
        recentLimit,
      ),
    [interfaceEntries, usage.data, viewTab, recentLimit],
  );
  const usageByKey = useMemo(() => {
    const map = new Map<string, InterfaceUsage>();
    for (const item of usage.data ?? []) {
      if (item.category === viewTab) {
        map.set(item.interface_key, item);
      }
    }
    return map;
  }, [usage.data, viewTab]);
  const pinDisabled = usage.isPending || usage.isError || pin.isPending;
  const selectedPinned = Boolean(
    viewSelected && usageByKey.get(viewSelected)?.pinned_at,
  );
  const [collapsedGroups, setCollapsedGroups] = useState<
    Record<string, boolean>
  >({});
  const selectedGroup = groups.pinned.some(
    (entry) => entry.key === viewSelected,
  )
    ? "pinned"
    : groups.recent.some((entry) => entry.key === viewSelected)
      ? "recent"
      : groups.others.some((entry) => entry.key === viewSelected)
        ? "others"
        : null;
  const groupExpanded = (key: string) =>
    !collapsedGroups[key] || selectedGroup === key;
  const toggleGroup = (key: string) =>
    setCollapsedGroups((current) => ({
      ...current,
      [key]: !current[key],
    }));
  const hasKeyword = Boolean(filter.trim());
  const showGroups =
    !hasKeyword &&
    usageReady &&
    (groups.pinned.length > 0 || groups.recent.length > 0);
  const selectedFilteredOut = Boolean(
    viewSelected &&
    hasKeyword &&
    interfaceEntries.some((entry) => entry.key === viewSelected) &&
    ![...search.nameHits, ...search.contentHits].some(
      (entry) => entry.key === viewSelected,
    ),
  );

  const currentTool = (capabilities.data?.tools ?? []).find(
    (t) => t.name === viewSelected,
  );
  const toolHeaderParamList = useMemo(
    () =>
      headerParamsEnabled && currentTool
        ? toolHeaderParams(currentTool.input_schema)
        : [],
    [headerParamsEnabled, currentTool],
  );
  const currentPrompt = (capabilities.data?.prompts ?? []).find(
    (p) => p.name === viewSelected,
  );
  // 字段级历史值建议：开关未加载/失败按关闭处理，关闭时不发起查询。
  const paramHistoryScope = (() => {
    if (settings.data?.param_history_enabled !== true) return null;
    if (viewTab === "tools" && currentTool) {
      return {
        method: "tools_call" as const,
        target: currentTool.name,
        fields: schemaHistoryFields(currentTool.input_schema),
      };
    }
    if (viewTab === "prompts" && currentPrompt) {
      return {
        method: "prompts_get" as const,
        target: currentPrompt.name,
        fields: promptHistoryFields(currentPrompt.arguments),
      };
    }
    return null;
  })();
  const paramHistoryFieldsKey = paramHistoryScope?.fields.join("\u0000") ?? "";
  const paramHistoryQuery = useQuery({
    queryKey: [
      "param-history",
      currentServerId,
      paramHistoryScope?.method,
      paramHistoryScope?.target,
      paramHistoryFieldsKey,
    ],
    queryFn: () =>
      listParamHistory({
        serverId: currentServerId ?? "",
        method: paramHistoryScope?.method ?? "tools_call",
        target: paramHistoryScope?.target ?? "",
        fields: paramHistoryScope?.fields ?? [],
      }),
    enabled: Boolean(
      currentServerId &&
      paramHistoryScope &&
      paramHistoryScope.fields.length > 0,
    ),
  });
  const paramHistory = paramHistoryScope
    ? (paramHistoryQuery.data ?? {})
    : undefined;
  const currentTemplate = (capabilities.data?.resource_templates ?? []).find(
    (t) => t.uri_template === viewSelected,
  );
  const templateNames = currentTemplate
    ? extractTemplateVariables(currentTemplate.uri_template)
    : [];
  const resolvedTemplateUri = currentTemplate
    ? templateNames.reduce(
        (uri, name) => uri.replace(`{${name}}`, viewTemplateVars[name] ?? ""),
        currentTemplate.uri_template,
      )
    : "";
  const missingTemplateVars = templateNames.filter((name) =>
    isBlank(viewTemplateVars[name]),
  );
  const resourceKnown = (capabilities.data?.resources ?? []).some(
    (resource) => resource.uri === viewSelected,
  );
  const missingPromptArgs = (currentPrompt?.arguments ?? [])
    .filter(
      (arg) => arg.required && isBlank(String(promptArgs[arg.name] ?? "")),
    )
    .map((arg) => arg.name);

  const resultMatches = Boolean(
    result &&
    resultContext &&
    currentServerId &&
    resultContext.serverId === currentServerId &&
    resultContext.view === viewTab &&
    ((viewTab === "tools" &&
      resultContext.method === "tools_call" &&
      currentTool &&
      resultContext.target === currentTool.name) ||
      (viewTab === "prompts" &&
        resultContext.method === "prompts_get" &&
        currentPrompt &&
        resultContext.target === currentPrompt.name) ||
      (viewTab === "resources" &&
        resultContext.method === "resources_read" &&
        resultContext.target === viewSelected) ||
      (viewTab === "templates" &&
        resultContext.method === "resources_read" &&
        currentTemplate &&
        resultContext.target === currentTemplate.uri_template)),
  );
  // 结果面板状态：收起 / 事件面板优先于分栏与最大化
  const resultCollapsedView = resultCollapsed || eventPanelOpen;
  const resultVisible = resultMatches && !resultCollapsedView;
  const maximizedActive = resultMaximized && resultVisible;
  const splitActive = resultVisible && !resultMaximized;

  // 最大化状态下按 Esc 还原分栏；避开模态浮层与输入控件
  useEffect(() => {
    if (!maximizedActive) return;
    function handleEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      setResultMaximized(false);
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [maximizedActive]);

  function clearSelectionState() {
    setSelected("");
    setToolArgs({});
    setToolJsonText(null);
    setToolJsonMode(false);
    setPromptArgs({});
    setTemplateVars({});
    setPendingResource(null);
    setToolForceSend(false);
    setPromptSubmitted(false);
    setPromptForceSend(false);
    setHistoryNotice(null);
    setFormNonce((value) => value + 1);
  }

  function clearResultState() {
    setResult(null);
    setResultContext(null);
    setResultCollapsed(false);
    setResultMaximized(false);
  }

  function resetCallState() {
    clearSelectionState();
    clearResultState();
    setEventPanelServerId(null);
  }

  function updatePromptArgs(next: Record<string, unknown>) {
    setPromptArgs(next);
    setPromptForceSend(false);
    setHistoryNotice(null);
    if (currentServer && currentPrompt) {
      useDraftStore
        .getState()
        .save(draftKey(currentServer.id, "prompts_get", currentPrompt.name), {
          args: next,
        });
    }
  }

  function updateTemplateVars(next: Record<string, string>) {
    setTemplateVars(next);
    if (currentServer && currentTemplate) {
      useDraftStore
        .getState()
        .save(
          draftKey(
            currentServer.id,
            "resources_read",
            currentTemplate.uri_template,
          ),
          { args: next },
        );
    }
  }

  function handleToolArgsChange(next: Record<string, unknown>) {
    setToolArgs(next);
    setToolForceSend(false);
    setHistoryNotice(null);
  }

  function handleToolDraftChange(draft: DraftPatch) {
    setToolJsonText(draft.jsonText ?? null);
    setToolJsonMode(draft.jsonMode ?? false);
    if (currentServer && currentTool) {
      useDraftStore
        .getState()
        .save(
          draftKey(currentServer.id, "tools_call", currentTool.name),
          draft,
        );
    }
  }

  function selectItem(key: string, targetTab: Tab = viewTab) {
    setTab(targetTab);
    clearSelectionState();
    setResultMaximized(false);
    setSelected(key);
    if (!currentServer) return;

    useInterfaceSelectionStore
      .getState()
      .remember(currentServer.id, targetTab, key);

    if (targetTab === "tools") {
      const nextTool = capabilities.data?.tools.find(
        (tool) => tool.name === key,
      );
      const draft = useDraftStore
        .getState()
        .get(draftKey(currentServer.id, draftMethodForTab(targetTab), key));
      setToolArgs(
        draft
          ? filterKnownTopLevel(nextTool?.input_schema, draft.args).value
          : {},
      );
      setToolJsonText(draft?.jsonText ?? null);
      setToolJsonMode(draft?.jsonMode ?? false);
      return;
    }

    if (targetTab === "prompts") {
      const nextPrompt = capabilities.data?.prompts.find(
        (prompt) => prompt.name === key,
      );
      const names = new Set(
        (nextPrompt?.arguments ?? []).map((arg) => arg.name),
      );
      const draft = useDraftStore
        .getState()
        .get(draftKey(currentServer.id, draftMethodForTab(targetTab), key));
      const draftArgs = draft?.args ?? {};
      setPromptArgs(
        Object.fromEntries(
          Object.entries(draftArgs)
            .filter(([name]) => names.has(name))
            .map(([name, value]) => [name, String(value ?? "")]),
        ),
      );
      return;
    }

    if (targetTab === "templates") {
      const draft = useDraftStore
        .getState()
        .get(draftKey(currentServer.id, draftMethodForTab(targetTab), key));
      const draftArgs = draft?.args ?? {};
      setTemplateVars(
        Object.fromEntries(
          Object.entries(draftArgs).map(([name, value]) => [
            name,
            String(value ?? ""),
          ]),
        ),
      );
    }
  }

  function changeTab(next: Tab) {
    if (next === viewTab) return;
    setTab(next);
    clearSelectionState();
    setResultMaximized(false);
    if (!currentServer || !capabilities.data) return;
    if (capabilities.data.server_id !== currentServer.id) return;

    const lastKey = useInterfaceSelectionStore
      .getState()
      .get(currentServer.id, next);
    if (!lastKey) return;

    const targetEntries = buildInterfaceEntries(capabilities.data, next);
    if (!targetEntries.some((entry) => entry.key === lastKey)) return;
    selectItem(lastKey, next);
  }

  function submitTool(force: boolean) {
    if (!ready || !currentTool || !currentServer || sendTool.isPending) return;
    const form = toolFormRef.current;
    if (!form) return;

    const context: ResultContext = {
      serverId: currentServer.id,
      method: "tools_call",
      view: "tools",
      target: currentTool.name,
    };

    if (!force) {
      const result = form.validate();
      // JSON 解析失败时无法确定要发送什么，不提供「仍要发送」
      if (result.parseError) {
        setToolForceSend(false);
        return;
      }
      if (result.errors.length > 0 || result.emptyOptionalKeys.length > 0) {
        setToolForceSend(true);
        return;
      }
      setToolForceSend(false);
      sendTool.mutate({ name: currentTool.name, args: result.value, context });
      return;
    }

    const result = form.readValue();
    // JSON 解析失败时无法确定要发送什么，退回到展示错误
    if (result.parseError) {
      form.validate();
      return;
    }
    setToolForceSend(false);
    sendTool.mutate({ name: currentTool.name, args: result.value, context });
  }

  function submitPrompt(force: boolean) {
    if (!ready || !currentPrompt || !currentServer || fetchPrompt.isPending)
      return;
    if (!force && missingPromptArgs.length > 0) {
      setPromptSubmitted(true);
      setPromptForceSend(true);
      return;
    }
    setPromptSubmitted(false);
    setPromptForceSend(false);
    fetchPrompt.mutate({
      name: currentPrompt.name,
      args: promptArgs,
      context: {
        serverId: currentServer.id,
        method: "prompts_get",
        view: "prompts",
        target: currentPrompt.name,
      },
    });
  }

  function handleShortcut(event: KeyboardEvent, action: () => void) {
    if (event.repeat) return;
    if (!(event.ctrlKey || event.metaKey) || event.key !== "Enter") return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    event.preventDefault();
    action();
  }

  function readTemplate() {
    if (!ready || !currentTemplate || !currentServer || readRes.isPending)
      return;
    if (missingTemplateVars.length > 0) return;
    readRes.mutate({
      uri: resolvedTemplateUri,
      context: {
        serverId: currentServer.id,
        method: "resources_read",
        view: "templates",
        target: currentTemplate.uri_template,
        resolvedTarget: resolvedTemplateUri,
      },
    });
  }

  function historyContextMatches(context: RecentParamsContext): boolean {
    if (!currentServer || context.serverId !== currentServer.id) return false;
    return (
      (context.method === "tools_call" &&
        viewTab === "tools" &&
        currentTool?.name === context.target) ||
      (context.method === "prompts_get" &&
        viewTab === "prompts" &&
        currentPrompt?.name === context.target)
    );
  }

  function applyToolHistory(
    params: Record<string, unknown>,
    item: RecentCallParam,
    context: RecentParamsContext,
  ) {
    if (!currentServer || !currentTool) return;
    if (!historyContextMatches(context)) return;
    const filtered = filterKnownTopLevel(currentTool.input_schema, params);
    const previousSnapshot = toolFormRef.current?.snapshot() ?? null;
    setToolArgs(filtered.value);
    toolFormRef.current?.apply(filtered.value);
    setHistoryNotice({
      kind: "tool",
      context,
      label: formatDateTime(item.created_at),
      previousSnapshot,
      dropped: filtered.dropped,
      unknown: filtered.unknown,
      disallowsAdditional: filtered.disallowsAdditional,
      empty: Object.keys(params).length === 0,
    });
  }

  function applyPromptHistory(
    params: Record<string, unknown>,
    item: RecentCallParam,
    context: RecentParamsContext,
  ) {
    if (!currentServer || !currentPrompt) return;
    if (!historyContextMatches(context)) return;
    const names = new Set(currentPrompt.arguments.map((arg) => arg.name));
    const value: Record<string, string> = {};
    let dropped = 0;
    for (const [key, raw] of Object.entries(params)) {
      if (names.has(key)) value[key] = String(raw ?? "");
      else dropped += 1;
    }
    const previousArgs = promptArgs;
    updatePromptArgs(value);
    setHistoryNotice({
      kind: "prompt",
      context,
      label: formatDateTime(item.created_at),
      previousArgs,
      dropped,
      unknown: 0,
      disallowsAdditional: false,
      empty: Object.keys(params).length === 0,
    });
  }

  function undoHistory() {
    const notice = historyNotice;
    if (!notice || !historyContextMatches(notice.context)) return;
    if (notice.kind === "tool") {
      if (!notice.previousSnapshot) return;
      toolFormRef.current?.restore(notice.previousSnapshot);
    } else {
      updatePromptArgs(notice.previousArgs);
    }
    setHistoryNotice(null);
  }

  function historyNoticeMatches(): boolean {
    return Boolean(
      historyNotice && historyContextMatches(historyNotice.context),
    );
  }

  function historyNoticeDetail(notice: HistoryNotice): string | null {
    if (notice.empty) return t("explorer.historyNotice.empty");
    if (notice.dropped > 0) {
      return t("explorer.historyNotice.dropped", {
        count: notice.dropped,
      });
    }
    if (notice.disallowsAdditional && notice.unknown > 0) {
      return t("explorer.historyNotice.additional", {
        count: notice.unknown,
      });
    }
    if (notice.unknown > 0) {
      return t("explorer.historyNotice.unknown", {
        count: notice.unknown,
      });
    }
    return null;
  }

  return (
    <section className="flex h-full flex-col">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold text-slate-800">
          {t("explorer.title")}
        </h2>
        <ServerSelect
          servers={serverList}
          value={currentServer?.id ?? ""}
          onChange={(id) => {
            setServerId(id);
            resetCallState();
          }}
          className="rounded border border-slate-200 px-2 py-1 text-sm"
          ariaLabel={t("explorer.selectServer")}
        />
        <ServerStatusActions key={currentServer?.id} server={currentServer} />
        <button
          type="button"
          className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-40"
          disabled={!ready}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? t("explorer.refreshing") : t("explorer.refresh")}
        </button>
        <button
          type="button"
          className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-40"
          disabled={!ready || !capabilities.data || !currentServerId}
          onClick={() => setExportOpen(true)}
        >
          {t("explorer.export")}
        </button>
        {capabilities.data?.stale ? (
          <span className="text-xs text-amber-600">{t("explorer.stale")}</span>
        ) : null}
      </div>

      {currentServer && !ready ? (
        <ConnectionBanner server={currentServer} className="mb-3" />
      ) : null}

      {capabilities.data?.warnings.length ? (
        <div className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
          <div className="font-medium">{t("explorer.warningsTitle")}</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {capabilities.data.warnings.map((warning, index) => (
              <li key={`${index}:${warning}`}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {replayBanner ? (
        <div className="mb-3 flex items-center gap-2 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-700">
          <span className="truncate">
            {t("explorer.replayBanner", {
              method: CALL_METHOD_LABEL[replayBanner.method],
              target: replayBanner.target,
            })}
          </span>
          <button
            type="button"
            className="ml-auto rounded border border-sky-200 px-2 py-0.5 text-[11px] hover:bg-sky-100"
            onClick={() => setReplayBanner(null)}
          >
            {t("explorer.close")}
          </button>
        </div>
      ) : null}

      <div className="mb-3 flex items-center gap-2">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`rounded px-2 py-1 text-xs ${
              viewTab === item.key
                ? "bg-slate-800 text-white"
                : "border border-slate-200 text-slate-600 hover:bg-slate-50"
            }`}
            onClick={() => changeTab(item.key)}
          >
            {t(item.labelKey)}
            <span className="ml-1 text-[10px] opacity-70">
              {item.key === "tools"
                ? (capabilities.data?.tools.length ?? 0)
                : item.key === "resources"
                  ? (capabilities.data?.resources.length ?? 0)
                  : item.key === "templates"
                    ? (capabilities.data?.resource_templates.length ?? 0)
                    : (capabilities.data?.prompts.length ?? 0)}
            </span>
          </button>
        ))}
      </div>

      {servers.isLoading ? (
        <div className="text-sm text-slate-400">
          {t("explorer.loadingServers")}
        </div>
      ) : servers.isError ? (
        <div className="text-sm text-red-500">
          {t("explorer.serversLoadFailed", { error: String(servers.error) })}
        </div>
      ) : missingServer ? (
        <EmptyState
          title={t("explorer.missingServerTitle")}
          description={t("explorer.missingServerDescription")}
        />
      ) : !currentServer ? (
        <EmptyState
          title={t("explorer.noServerTitle")}
          description={t("explorer.noServerDescription")}
        />
      ) : !ready && !cachedCapabilities ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <EmptyState
            title={
              currentServer.state.state === "connecting"
                ? t("explorer.connectingTitle")
                : currentServer.state.state === "degraded"
                  ? t("explorer.degradedTitle")
                  : currentServer.state.state === "lost" ||
                      currentServer.state.state === "error"
                    ? t("explorer.unavailableTitle")
                    : t("explorer.disconnectedTitle")
            }
            description={
              currentServer.state.state === "connecting"
                ? t("explorer.connectingDescription")
                : currentServer.state.state === "degraded"
                  ? t("explorer.degradedDescription")
                  : currentServer.state.state === "lost"
                    ? t("explorer.lostDescription")
                    : currentServer.state.state === "error"
                      ? t("explorer.errorDescription")
                      : t("explorer.disconnectedDescription")
            }
          />
        </div>
      ) : capabilities.isLoading && !cachedCapabilities ? (
        <div className="text-sm text-slate-400">
          {t("explorer.enumerating")}
        </div>
      ) : capabilities.isError && !cachedCapabilities ? (
        <div className="text-sm text-red-500">
          {t("explorer.enumerateFailed", {
            error: String(capabilities.error),
          })}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4">
          <div className="flex w-72 shrink-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="space-y-2 border-b border-slate-100 p-2">
              <div className="relative">
                <input
                  ref={searchInputRef}
                  aria-label={t("explorer.searchAria")}
                  className="w-full rounded border border-slate-200 px-2 py-1 pr-7 text-xs"
                  placeholder={
                    searchScope === "name"
                      ? t("explorer.searchPlaceholderName")
                      : t("explorer.searchPlaceholderAll")
                  }
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" || !filter) return;
                    event.preventDefault();
                    setFilter("");
                  }}
                />
                {filter ? (
                  <button
                    type="button"
                    aria-label={t("explorer.clearSearchAria")}
                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded px-1 text-sm leading-none text-slate-400 hover:text-slate-600"
                    onClick={() => {
                      setFilter("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex overflow-hidden rounded border border-slate-200 text-[11px]">
                  <button
                    type="button"
                    aria-pressed={searchScope === "name"}
                    className={`px-2 py-0.5 ${
                      searchScope === "name"
                        ? "bg-slate-800 text-white"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                    onClick={() => setSearchScope("name")}
                  >
                    {t("explorer.scopeName")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={searchScope === "all"}
                    title={t("explorer.scopeAllTitle")}
                    className={`border-l border-slate-200 px-2 py-0.5 ${
                      searchScope === "all"
                        ? "bg-slate-800 text-white"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                    onClick={() => setSearchScope("all")}
                  >
                    {t("explorer.scopeAll")}
                  </button>
                </div>
                <span
                  aria-live="polite"
                  className="text-[11px] tabular-nums text-slate-400"
                >
                  {hasKeyword
                    ? `${search.total} / ${interfaceEntries.length}`
                    : t("explorer.count", {
                        count: interfaceEntries.length,
                      })}
                </span>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {interfaceEntries.length === 0 ? (
                <div className="p-3 text-xs text-slate-400">
                  {t("explorer.categoryEmpty")}
                </div>
              ) : search.total === 0 ? (
                <div className="space-y-2 p-3 text-xs text-slate-400">
                  <div>{t("explorer.noMatch")}</div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                      onClick={() => setFilter("")}
                    >
                      {t("explorer.clearSearch")}
                    </button>
                    {searchScope === "name" ? (
                      <button
                        type="button"
                        className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                        onClick={() => setSearchScope("all")}
                      >
                        {t("explorer.searchAllContent")}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : showGroups ? (
                <>
                  {groups.pinned.length > 0 ? (
                    <>
                      <InterfaceGroupHeader
                        label={t("explorer.pinned")}
                        count={groups.pinned.length}
                        collapsed={!groupExpanded("pinned")}
                        onToggle={() => toggleGroup("pinned")}
                      />
                      {groupExpanded("pinned")
                        ? groups.pinned.map((item) => (
                            <InterfaceListItem
                              key={item.key}
                              item={item}
                              selected={viewSelected === item.key}
                              keyword=""
                              showPin
                              pinned={
                                usageByKey.get(item.key)?.pinned_at != null
                              }
                              pinDisabled={pinDisabled}
                              onTogglePin={() =>
                                togglePin(
                                  viewTab,
                                  item.key,
                                  !(
                                    usageByKey.get(item.key)?.pinned_at != null
                                  ),
                                )
                              }
                              itemRef={
                                viewSelected === item.key
                                  ? selectedItemRef
                                  : undefined
                              }
                              onSelect={() => selectItem(item.key)}
                            />
                          ))
                        : null}
                    </>
                  ) : null}
                  {groups.recent.length > 0 ? (
                    <>
                      <InterfaceGroupHeader
                        label={t("explorer.recentUsed")}
                        count={groups.recent.length}
                        collapsed={!groupExpanded("recent")}
                        onToggle={() => toggleGroup("recent")}
                      />
                      {groupExpanded("recent")
                        ? groups.recent.map((item) => (
                            <InterfaceListItem
                              key={item.key}
                              item={item}
                              selected={viewSelected === item.key}
                              keyword=""
                              showPin
                              pinned={
                                usageByKey.get(item.key)?.pinned_at != null
                              }
                              pinDisabled={pinDisabled}
                              onTogglePin={() =>
                                togglePin(
                                  viewTab,
                                  item.key,
                                  !(
                                    usageByKey.get(item.key)?.pinned_at != null
                                  ),
                                )
                              }
                              itemRef={
                                viewSelected === item.key
                                  ? selectedItemRef
                                  : undefined
                              }
                              onSelect={() => selectItem(item.key)}
                            />
                          ))
                        : null}
                    </>
                  ) : null}
                  {groups.others.length > 0 ? (
                    <>
                      <InterfaceGroupHeader
                        label={t("explorer.others")}
                        count={groups.others.length}
                        collapsed={!groupExpanded("others")}
                        onToggle={() => toggleGroup("others")}
                      />
                      {groupExpanded("others")
                        ? groups.others.map((item) => (
                            <InterfaceListItem
                              key={item.key}
                              item={item}
                              selected={viewSelected === item.key}
                              keyword=""
                              showPin
                              pinned={
                                usageByKey.get(item.key)?.pinned_at != null
                              }
                              pinDisabled={pinDisabled}
                              onTogglePin={() =>
                                togglePin(
                                  viewTab,
                                  item.key,
                                  !(
                                    usageByKey.get(item.key)?.pinned_at != null
                                  ),
                                )
                              }
                              itemRef={
                                viewSelected === item.key
                                  ? selectedItemRef
                                  : undefined
                              }
                              onSelect={() => selectItem(item.key)}
                            />
                          ))
                        : null}
                    </>
                  ) : null}
                </>
              ) : (
                <>
                  {hasKeyword &&
                  search.nameHits.length > 0 &&
                  search.contentHits.length > 0 ? (
                    <SearchGroupHeader label={t("explorer.nameMatches")} />
                  ) : null}
                  {search.nameHits.map((item) => (
                    <InterfaceListItem
                      key={item.key}
                      item={item}
                      selected={viewSelected === item.key}
                      keyword={filter}
                      showPin
                      pinned={usageByKey.get(item.key)?.pinned_at != null}
                      pinDisabled={pinDisabled}
                      onTogglePin={() =>
                        togglePin(
                          viewTab,
                          item.key,
                          !(usageByKey.get(item.key)?.pinned_at != null),
                        )
                      }
                      itemRef={
                        viewSelected === item.key ? selectedItemRef : undefined
                      }
                      onSelect={() => selectItem(item.key)}
                    />
                  ))}
                  {search.contentHits.length > 0 ? (
                    <SearchGroupHeader label={t("explorer.contentMatches")} />
                  ) : null}
                  {search.contentHits.map((item) => (
                    <InterfaceListItem
                      key={item.key}
                      item={item}
                      selected={viewSelected === item.key}
                      keyword={filter}
                      showPin
                      pinned={usageByKey.get(item.key)?.pinned_at != null}
                      pinDisabled={pinDisabled}
                      onTogglePin={() =>
                        togglePin(
                          viewTab,
                          item.key,
                          !(usageByKey.get(item.key)?.pinned_at != null),
                        )
                      }
                      itemRef={
                        viewSelected === item.key ? selectedItemRef : undefined
                      }
                      onSelect={() => selectItem(item.key)}
                    />
                  ))}
                </>
              )}
              {selectedFilteredOut ? (
                <div className="sticky bottom-0 border-t border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-700">
                  {t("explorer.selectedFilteredOut")}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {maximizedActive ? (
              <div className="flex shrink-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                <span className="min-w-0 flex-1 truncate">
                  {t("explorer.requestSummary", {
                    method:
                      CALL_METHOD_LABEL[resultContext?.method ?? "tools_call"],
                    target:
                      resultContext?.resolvedTarget ??
                      resultContext?.target ??
                      "",
                  })}
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                  onClick={() => setResultMaximized(false)}
                >
                  {t("explorer.editParams")}
                </button>
              </div>
            ) : null}
            <div
              className={`space-y-3 overflow-y-auto pr-1 ${
                maximizedActive
                  ? "hidden"
                  : splitActive
                    ? "min-h-[96px]"
                    : "min-h-0 flex-1"
              }`}
              style={
                splitActive
                  ? { flexGrow: 1 - resultRatio, flexBasis: 0 }
                  : undefined
              }
            >
              {!viewSelected ? (
                <EmptyState
                  title={t("explorer.selectTitle")}
                  description={t("explorer.selectDescription")}
                />
              ) : viewTab === "tools" && currentTool ? (
                <div
                  className="space-y-3 rounded-lg border border-slate-200 bg-white p-4"
                  onKeyDown={(event) =>
                    handleShortcut(event, () => submitTool(false))
                  }
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <div className="text-sm font-medium text-slate-800">
                        {currentTool.name}
                      </div>
                      <PinButton
                        pinned={selectedPinned}
                        disabled={pinDisabled}
                        title={viewSelected}
                        onToggle={() =>
                          togglePin(viewTab, viewSelected, !selectedPinned)
                        }
                      />
                      <button
                        type="button"
                        className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                        onClick={() => setGenerateTarget(currentTool.name)}
                      >
                        {t("explorer.generateCases")}
                      </button>
                    </div>
                    {currentTool.description ? (
                      <div className="mt-1 text-xs text-slate-500">
                        {currentTool.description}
                      </div>
                    ) : null}
                    {toolHeaderParamList.length > 0 ? (
                      <div className="mt-1 text-[11px] text-sky-700">
                        {t("explorer.headerParams", {
                          count: toolHeaderParamList.length,
                          items: toolHeaderParamList
                            .map((item) => `${item.argument} -> ${item.header}`)
                            .join(t("common.listSeparator")),
                        })}
                      </div>
                    ) : null}
                  </div>
                  <details>
                    <summary className="cursor-pointer text-xs text-slate-400">
                      {t("explorer.rawSchema")}
                    </summary>
                    <div className="mt-2">
                      <JsonViewer
                        value={currentTool.input_schema}
                        defaultMode="text"
                        contentClassName="max-h-48 overflow-auto"
                      />
                    </div>
                  </details>
                  <SchemaForm
                    key={`${currentTool.name}:${formNonce}`}
                    ref={toolFormRef}
                    schema={currentTool.input_schema}
                    initial={toolArgs}
                    initialJsonText={toolJsonText ?? undefined}
                    initialJsonMode={toolJsonMode}
                    onChange={handleToolArgsChange}
                    onDraftChange={handleToolDraftChange}
                    onDirty={() => setHistoryNotice(null)}
                    showHeaderParams={headerParamsEnabled}
                    fieldHistory={paramHistory}
                    layout={normalizeFormLayout(
                      settings.data?.param_form_layout,
                    )}
                    onLayoutChange={(next) => updateFormLayout.mutate(next)}
                  />
                  {historyNoticeMatches() && historyNotice ? (
                    <div className="flex flex-wrap items-center gap-2 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-700">
                      <span>
                        {t("explorer.historyLoaded", {
                          label: historyNotice.label,
                          detail: historyNoticeDetail(historyNotice)
                            ? t("explorer.historyDetail", {
                                detail:
                                  historyNoticeDetail(historyNotice) ?? "",
                              })
                            : "",
                        })}
                      </span>
                      <button
                        type="button"
                        className="rounded border border-sky-200 bg-white px-2 py-0.5 text-[11px] hover:bg-sky-100 disabled:opacity-40"
                        disabled={
                          historyNotice.kind === "tool" &&
                          !historyNotice.previousSnapshot
                        }
                        onClick={undoHistory}
                      >
                        {t("explorer.undo")}
                      </button>
                    </div>
                  ) : null}
                  <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-slate-100 bg-white/95 px-4 py-2 backdrop-blur">
                    <button
                      type="button"
                      className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
                      disabled={!ready || sendTool.isPending}
                      aria-keyshortcuts="Control+Enter Meta+Enter"
                      title={
                        !ready
                          ? t("explorer.serverNotConnected")
                          : t("explorer.sendCallTitle")
                      }
                      onClick={() => submitTool(false)}
                    >
                      {sendTool.isPending
                        ? t("explorer.sending")
                        : t("explorer.sendCall")}
                    </button>
                    <RecentParamsButton
                      key={`${currentServer.id}:tools_call:${currentTool.name}`}
                      context={{
                        serverId: currentServer.id,
                        method: "tools_call",
                        target: currentTool.name,
                      }}
                      onApply={applyToolHistory}
                    />
                    {toolForceSend ? (
                      <button
                        type="button"
                        className="rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                        disabled={!ready || sendTool.isPending}
                        title={
                          !ready
                            ? t("explorer.serverNotConnected")
                            : t("explorer.forceSendTitle")
                        }
                        onClick={() => submitTool(true)}
                      >
                        {t("explorer.forceSend")}
                      </button>
                    ) : null}
                    {inFlightId ? (
                      <button
                        type="button"
                        className="rounded border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50"
                        onClick={() => {
                          void cancelCall(currentServer.id, inFlightId).catch(
                            (error) =>
                              toast.fromError(
                                error,
                                translate("explorer.cancelFailed"),
                              ),
                          );
                        }}
                      >
                        {t("explorer.cancel")}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : viewTab === "resources" ? (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1 break-all font-mono text-xs text-slate-600">
                      {viewSelected}
                    </div>
                    <PinButton
                      pinned={selectedPinned}
                      disabled={pinDisabled}
                      title={viewSelected}
                      onToggle={() =>
                        togglePin(viewTab, viewSelected, !selectedPinned)
                      }
                    />
                  </div>
                  {!resourceKnown ? (
                    <div className="text-[11px] text-amber-600">
                      {t("explorer.resourceUnknown")}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
                    disabled={!ready || readRes.isPending}
                    title={
                      !ready ? t("explorer.serverNotConnected") : undefined
                    }
                    onClick={() => {
                      if (!ready) return;
                      readRes.mutate({
                        uri: viewSelected,
                        context: {
                          serverId: currentServer.id,
                          method: "resources_read",
                          view: "resources",
                          target: viewSelected,
                        },
                      });
                    }}
                  >
                    {readRes.isPending
                      ? t("explorer.reading")
                      : t("explorer.readResource")}
                  </button>
                </div>
              ) : viewTab === "templates" && currentTemplate ? (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1 break-all font-mono text-xs text-slate-600">
                      {currentTemplate.uri_template}
                    </div>
                    <PinButton
                      pinned={selectedPinned}
                      disabled={pinDisabled}
                      title={viewSelected}
                      onToggle={() =>
                        togglePin(viewTab, viewSelected, !selectedPinned)
                      }
                    />
                  </div>
                  {templateNames.map((name) => {
                    const missing = isBlank(viewTemplateVars[name]);
                    return (
                      <label
                        key={name}
                        className="block space-y-1 text-xs text-slate-600"
                      >
                        <span className="flex flex-wrap items-center gap-1">
                          <span className="text-red-500" aria-hidden="true">
                            *
                          </span>
                          {name}
                          <span className="rounded bg-red-50 px-1 py-0.5 text-[10px] font-medium text-red-600">
                            {t("explorer.required")}
                          </span>
                        </span>
                        <input
                          aria-label={name}
                          aria-required="true"
                          aria-invalid={missing || undefined}
                          className={`w-full rounded border px-2 py-1 text-sm ${
                            missing
                              ? "border-red-300 bg-red-50/40"
                              : "border-slate-200"
                          }`}
                          value={viewTemplateVars[name] ?? ""}
                          onChange={(e) =>
                            updateTemplateVars({
                              ...viewTemplateVars,
                              [name]: e.target.value,
                            })
                          }
                        />
                      </label>
                    );
                  })}
                  {missingTemplateVars.length > 0 ? (
                    <div className="text-[11px] text-red-500">
                      {t("explorer.missingTemplateVars", {
                        names: missingTemplateVars.join(
                          t("common.listSeparator"),
                        ),
                      })}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
                    disabled={
                      !ready ||
                      readRes.isPending ||
                      missingTemplateVars.length > 0
                    }
                    title={
                      !ready ? t("explorer.serverNotConnected") : undefined
                    }
                    onClick={readTemplate}
                  >
                    {readRes.isPending
                      ? t("explorer.reading")
                      : t("explorer.generateAndRead")}
                  </button>
                  {resolvedTemplateUri ? (
                    <div className="break-all text-[11px] text-slate-400">
                      {t("explorer.upcomingRead", {
                        uri: resolvedTemplateUri,
                      })}
                    </div>
                  ) : null}
                </div>
              ) : viewTab === "prompts" && currentPrompt ? (
                <div
                  className="space-y-3 rounded-lg border border-slate-200 bg-white p-4"
                  onKeyDown={(event) =>
                    handleShortcut(event, () => submitPrompt(false))
                  }
                >
                  <div className="flex items-center gap-2">
                    <div className="text-sm font-medium text-slate-800">
                      {currentPrompt.name}
                    </div>
                    <PinButton
                      pinned={selectedPinned}
                      disabled={pinDisabled}
                      title={viewSelected}
                      onToggle={() =>
                        togglePin(viewTab, viewSelected, !selectedPinned)
                      }
                    />
                  </div>
                  {currentPrompt.arguments.map((arg) => {
                    const missing =
                      arg.required &&
                      isBlank(String(promptArgs[arg.name] ?? ""));
                    const showMissing = promptSubmitted && missing;
                    return (
                      <label
                        key={arg.name}
                        className="block space-y-1 text-xs text-slate-600"
                      >
                        <span className="flex flex-wrap items-center gap-1">
                          {arg.required ? (
                            <span className="text-red-500" aria-hidden="true">
                              *
                            </span>
                          ) : null}
                          {arg.name}
                          {arg.required ? (
                            <span className="rounded bg-red-50 px-1 py-0.5 text-[10px] font-medium text-red-600">
                              {t("explorer.required")}
                            </span>
                          ) : null}
                        </span>
                        <ParamHistoryInput
                          ariaLabel={arg.name}
                          ariaRequired={arg.required || undefined}
                          ariaInvalid={showMissing || undefined}
                          className={`w-full rounded border px-2 py-1 text-sm ${
                            showMissing
                              ? "border-red-300 bg-red-50/40"
                              : "border-slate-200"
                          }`}
                          value={String(promptArgs[arg.name] ?? "")}
                          onChange={(next) =>
                            updatePromptArgs({
                              ...promptArgs,
                              [arg.name]: next,
                            })
                          }
                          suggestions={historySuggestions(
                            paramHistory,
                            arg.name,
                            "string",
                          )}
                        />
                      </label>
                    );
                  })}
                  {promptSubmitted && missingPromptArgs.length > 0 ? (
                    <div className="text-[11px] text-red-500">
                      {t("explorer.missingPromptArgs", {
                        names: missingPromptArgs.join(
                          t("common.listSeparator"),
                        ),
                      })}
                    </div>
                  ) : null}
                  {historyNoticeMatches() && historyNotice ? (
                    <div className="flex flex-wrap items-center gap-2 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-700">
                      <span>
                        {t("explorer.historyLoaded", {
                          label: historyNotice.label,
                          detail: historyNoticeDetail(historyNotice)
                            ? t("explorer.historyDetail", {
                                detail:
                                  historyNoticeDetail(historyNotice) ?? "",
                              })
                            : "",
                        })}
                      </span>
                      <button
                        type="button"
                        className="rounded border border-sky-200 bg-white px-2 py-0.5 text-[11px] hover:bg-sky-100"
                        onClick={undoHistory}
                      >
                        {t("explorer.undo")}
                      </button>
                    </div>
                  ) : null}
                  <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-slate-100 bg-white/95 px-4 py-2 backdrop-blur">
                    <button
                      type="button"
                      className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
                      disabled={!ready || fetchPrompt.isPending}
                      aria-keyshortcuts="Control+Enter Meta+Enter"
                      title={
                        !ready
                          ? t("explorer.serverNotConnected")
                          : t("explorer.fetchPromptTitle")
                      }
                      onClick={() => submitPrompt(false)}
                    >
                      {fetchPrompt.isPending
                        ? t("explorer.fetching")
                        : t("explorer.fetchPrompt")}
                    </button>
                    <RecentParamsButton
                      key={`${currentServer.id}:prompts_get:${currentPrompt.name}`}
                      context={{
                        serverId: currentServer.id,
                        method: "prompts_get",
                        target: currentPrompt.name,
                      }}
                      onApply={applyPromptHistory}
                    />
                    {promptForceSend ? (
                      <button
                        type="button"
                        className="rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                        disabled={!ready || fetchPrompt.isPending}
                        title={
                          !ready
                            ? t("explorer.serverNotConnected")
                            : t("explorer.forceSendTitle")
                        }
                        onClick={() => submitPrompt(true)}
                      >
                        {t("explorer.forceSend")}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
                  <div className="break-all text-sm font-medium text-amber-800">
                    {t("explorer.missingInterface", { name: viewSelected })}
                  </div>
                  <div className="text-xs text-amber-700">
                    {t("explorer.missingInterfaceDescription")}
                  </div>
                  <button
                    type="button"
                    className="rounded border border-amber-300 px-2 py-1 text-xs text-amber-800 hover:bg-amber-100 disabled:opacity-40"
                    disabled={!ready || refresh.isPending}
                    onClick={() => refresh.mutate()}
                  >
                    {refresh.isPending
                      ? t("explorer.refreshing")
                      : t("explorer.refresh")}
                  </button>
                  {viewTab === "templates" ? (
                    <div className="break-all font-mono text-xs text-slate-600">
                      {t("explorer.uriLabel", { uri: viewSelected })}
                    </div>
                  ) : (
                    <JsonViewer
                      value={viewTab === "tools" ? toolArgs : promptArgs}
                      defaultMode="tree"
                      contentClassName="max-h-40 overflow-auto"
                    />
                  )}
                </div>
              )}
            </div>

            {(() => {
              const inlineReason =
                resultMatches && result?.error?.kind === "transport_closed"
                  ? (result.error.reason ?? "")
                  : null;
              if (!ready || inlineReason === null) return null;
              return (
                <div
                  role="status"
                  className="mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
                >
                  <span className="min-w-0 flex-1 break-all">
                    {t("explorer.transportLostHint", { reason: inlineReason })}
                  </span>
                  <button
                    type="button"
                    className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] hover:bg-amber-100 disabled:opacity-40"
                    disabled={reconnectState.pending}
                    onClick={() => void reconnectState.reconnect()}
                  >
                    {reconnectState.pending
                      ? t("connectionBanner.processing")
                      : t("connectionBanner.reconnect")}
                  </button>
                </div>
              );
            })()}

            {result && !resultMatches ? (
              <div className="shrink-0 flex flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                <span>
                  {t("explorer.previousResult", {
                    view: t(viewLabelKey(resultContext?.view ?? "tools")),
                    target:
                      resultContext?.resolvedTarget ??
                      resultContext?.target ??
                      result.target,
                  })}
                </span>
                <button
                  type="button"
                  className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] hover:bg-amber-100"
                  onClick={clearResultState}
                >
                  {t("explorer.clearResult")}
                </button>
              </div>
            ) : null}

            {splitActive ? (
              <PaneDivider
                ratio={resultRatio}
                min={MIN_SPLIT_RATIO}
                max={MAX_SPLIT_RATIO}
                defaultValue={DEFAULT_SPLIT_RATIO}
                onChange={setResultRatio}
                onReset={() => setResultRatio(DEFAULT_SPLIT_RATIO)}
                ariaLabel={t("explorer.paneDivider")}
              />
            ) : null}

            {result && resultMatches ? (
              <div
                className={
                  resultCollapsedView
                    ? "shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white"
                    : maximizedActive
                      ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
                      : "flex min-h-[140px] min-w-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
                }
                style={
                  splitActive
                    ? { flexGrow: resultRatio, flexBasis: 0 }
                    : undefined
                }
              >
                <div className="flex shrink-0 items-center gap-2 border-b border-slate-100 py-1.5 pl-3 pr-2 text-xs text-slate-600">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-70"
                    aria-expanded={!resultCollapsed && !eventPanelOpen}
                    disabled={eventPanelOpen}
                    title={
                      eventPanelOpen
                        ? t("explorer.resultEventPanel")
                        : resultCollapsed
                          ? t("explorer.resultExpand")
                          : t("explorer.resultCollapse")
                    }
                    onClick={() =>
                      setResultCollapsed((current) => !current)
                    }
                  >
                    <span className="truncate">
                      {t("explorer.resultTitle")} ·{" "}
                      {result.status === "ok"
                        ? t("explorer.statusOk")
                        : result.status === "error"
                          ? t("explorer.statusError")
                          : t("explorer.statusCanceled")}{" "}
                      · {result.duration_ms}ms
                    </span>
                    <span className="ml-auto shrink-0 text-slate-400">
                      {eventPanelOpen
                        ? t("explorer.resultEventPanelShort")
                        : resultCollapsed
                          ? t("explorer.resultExpandShort")
                          : t("explorer.resultCollapseShort")}
                    </span>
                  </button>
                  {!resultCollapsedView ? (
                    <button
                      type="button"
                      className="shrink-0 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                      aria-pressed={maximizedActive}
                      title={
                        maximizedActive
                          ? t("explorer.resultRestoreTitle")
                          : t("explorer.resultMaximizeTitle")
                      }
                      onClick={() =>
                        setResultMaximized((current) => !current)
                      }
                    >
                      {maximizedActive
                        ? t("explorer.resultRestoreShort")
                        : t("explorer.resultMaximizeShort")}
                    </button>
                  ) : null}
                </div>
                {resultCollapsedView ? null : (
                  <div className="min-h-0 flex-1" aria-live="polite">
                    <ResultViewer fill record={result} />
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
      {currentServer ? (
        <EventPanel
          key={currentServer.id}
          serverId={currentServer.id}
          onOpenChange={(open) => {
            setEventPanelServerId(open ? currentServer.id : null);
            if (open) setResultCollapsed(true);
          }}
        />
      ) : null}
      {exportOpen && currentServerId ? (
        <ExportPreviewDialog
          key={`${currentServerId}:${exportFormat}:${includeSchema}`}
          title={t("explorer.exportTitle")}
          defaultFilename={`${
            exportFormat === "csv"
              ? "mcptester-interfaces"
              : exportFormat === "csv_params"
                ? "mcptester-interface-params"
                : "mcptester-capabilities"
          }-${exportSlug(currentServer?.name ?? "server")}-${exportTimestamp()}.${
            exportFormat === "json" ? "json" : "csv"
          }`}
          load={() => {
            if (!ready || !currentServerId) {
              return Promise.reject(
                new Error(translate("explorer.serverNotConnected")),
              );
            }
            return previewCapabilityExport(
              currentServerId,
              exportFormat,
              includeSchema,
            );
          }}
          onSave={(path) => {
            if (!ready || !currentServerId) {
              return Promise.reject(
                new Error(translate("explorer.serverNotConnected")),
              );
            }
            return exportCapabilityExport(
              currentServerId,
              exportFormat,
              path,
              includeSchema,
            );
          }}
          onClose={() => setExportOpen(false)}
          filters={
            exportFormat === "json"
              ? [{ name: "JSON", extensions: ["json"] }]
              : [{ name: "CSV", extensions: ["csv"] }]
          }
          extra={
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <select
                aria-label={t("explorer.exportFormatAria")}
                className="rounded border border-slate-200 px-2 py-1 text-xs"
                value={exportFormat}
                onChange={(event) =>
                  setExportFormat(event.target.value as CapabilityExportFormat)
                }
              >
                <option value="csv">{t("explorer.exportCsv")}</option>
                <option value="csv_params">
                  {t("explorer.exportCsvParams")}
                </option>
                <option value="json">{t("explorer.exportJson")}</option>
              </select>
              {exportFormat === "csv" ? (
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={includeSchema}
                    onChange={(event) => setIncludeSchema(event.target.checked)}
                  />
                  {t("explorer.includeSchema")}
                </label>
              ) : null}
            </div>
          }
        />
      ) : null}
      {generateTarget && currentServerId ? (
        <GenerationDialog
          key={`${currentServerId}:${generateTarget}`}
          serverId={currentServerId}
          lockedTarget={{ method: "tools_call", target: generateTarget }}
          onClose={() => setGenerateTarget(null)}
          onSaved={() => {
            void queryClient.invalidateQueries({ queryKey: ["test-cases"] });
            void queryClient.invalidateQueries({ queryKey: ["test-suites"] });
          }}
          onViewCases={(suiteId) =>
            navigate(
              `/tests?server_id=${encodeURIComponent(currentServerId)}&suite_id=${encodeURIComponent(suiteId)}`,
            )
          }
          onManageSuites={() =>
            navigate(
              `/tests?server_id=${encodeURIComponent(currentServerId)}`,
            )
          }
        />
      ) : null}
    </section>
  );
}
