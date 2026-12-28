import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getAppInfo,
  openConfigDir,
  openDataDir,
  reloadBootstrapConfig,
} from "../api/app";
import {
  getSettings,
  persistLocale,
  updateSettings,
  type Settings,
} from "../api/settings";
import { translate, useT } from "../i18n";
import type { Locale } from "../i18n/types";
import { applyLocale } from "../stores/locale";
import { confirmAction } from "../lib/confirm";
import { clearInterfaceUsage } from "../api/interfaceUsage";
import { clampRecentLimit } from "../lib/interfaceUsage";
import { normalizeFormLayout } from "../lib/schema";
import { toast } from "../stores/toast";

/** 设置页：界面语言 / 超时 / 保留策略 / 缓冲 / 自动重连 + 运行目录与启动配置 */
export function SettingsPage() {
  const { t, locale } = useT();
  const queryClient = useQueryClient();
  const appInfo = useQuery({ queryKey: ["appInfo"], queryFn: getAppInfo });
  const settings = useQuery({ queryKey: ["settings"], queryFn: getSettings });
  const [draft, setDraft] = useState<Settings | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 编辑草稿优先；未编辑时直接使用已加载设置（避免 effect 同步状态）
  const effective: Settings | null = draft ?? settings.data ?? null;

  const save = useMutation({
    mutationFn: (next: Settings) => updateSettings(next),
    onSuccess: (saved) => {
      queryClient.setQueryData(["settings"], saved);
      setDraft(saved);
      setNotice(t("settings.savedNotice"));
    },
    onError: (error) => setNotice(String(error)),
  });

  const persistLocaleMutation = useMutation({
    mutationFn: (next: Locale) => persistLocale(next),
  });

  const clearRecent = useMutation({
    mutationFn: () => clearInterfaceUsage(null),
    onSuccess: (count) => {
      void queryClient.invalidateQueries({ queryKey: ["interface-usage"] });
      toast.success(t("settings.clearRecentDone", { count }));
    },
    onError: (error) => toast.fromError(error, t("settings.clearRecentFailed")),
  });

  function changeLocale(next: Locale) {
    const previous = locale;
    applyLocale(next);
    persistLocaleMutation.mutate(next, {
      onSuccess: (saved) => {
        queryClient.setQueryData(["settings"], saved);
        setDraft((current) =>
          current ? { ...current, locale: saved.locale } : current,
        );
        toast.success(translate("settings.languageChanged"));
      },
      onError: (error) => {
        applyLocale(previous);
        toast.fromError(error, translate("settings.languageChangeFailed"));
      },
    });
  }

  const reloadConfig = useMutation({
    mutationFn: reloadBootstrapConfig,
    onSuccess: (report) => {
      void queryClient.invalidateQueries({ queryKey: ["appInfo"] });
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
      const firstFailure = report.failed[0];
      if (report.status === "not_found") {
        setNotice(t("settings.reload.notFound"));
      } else if (report.status === "error") {
        setNotice(
          t("settings.reload.failed", {
            reason: firstFailure?.reason ?? t("settings.reload.unknown"),
          }),
        );
      } else {
        setNotice(
          t("settings.reload.applied", {
            added: report.added,
            skipped: report.skipped,
            failed: report.failed.length,
            first: firstFailure
              ? t("settings.reload.firstFailure", {
                  key: firstFailure.key,
                  reason: firstFailure.reason,
                })
              : "",
          }),
        );
      }
    },
    onError: (error) => setNotice(String(error)),
  });

  return (
    <section className="flex h-full flex-col">
      <h2 className="mb-4 text-xl font-semibold text-slate-800">
        {t("settings.title")}
      </h2>

      <div className="max-w-2xl space-y-4">
        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="text-xs font-medium text-slate-500">
            {t("settings.interface")}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-600">
              {t("settings.language")}
              <select
                aria-label={t("settings.language")}
                className="rounded border border-slate-200 px-2 py-1 text-sm"
                value={locale}
                disabled={persistLocaleMutation.isPending}
                onChange={(event) => changeLocale(event.target.value as Locale)}
              >
                <option value="zh-CN">{t("settings.languageZh")}</option>
                <option value="en-US">{t("settings.languageEn")}</option>
              </select>
            </label>
            <span className="text-xs text-slate-400">
              {t("settings.languageHint")}
            </span>
          </div>
          {effective ? (
            <div className="flex flex-wrap items-end gap-3">
              <NumberField
                label={t("settings.recentLimit")}
                value={effective.explorer_recent_limit}
                min={0}
                max={50}
                step={1}
                onChange={(value) =>
                  setDraft({
                    ...effective,
                    explorer_recent_limit: clampRecentLimit(value),
                  })
                }
              />
              <span className="text-xs text-slate-400">
                {t("settings.recentLimitHint")}
              </span>
              <button
                type="button"
                className="rounded border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-50 disabled:opacity-40"
                disabled={clearRecent.isPending}
                onClick={() => {
                  void (async () => {
                    if (await confirmAction(t("settings.clearRecentConfirm"))) {
                      clearRecent.mutate();
                    }
                  })();
                }}
              >
                {clearRecent.isPending
                  ? t("settings.clearRecentRunning")
                  : t("settings.clearRecent")}
              </button>
            </div>
          ) : null}
          {effective ? (
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={effective.param_history_enabled}
                  onChange={(event) =>
                    setDraft({
                      ...effective,
                      param_history_enabled: event.target.checked,
                    })
                  }
                />
                {t("settings.paramHistory")}
              </label>
              <div className="text-xs text-slate-400">
                {t("settings.paramHistoryHint")}
              </div>
            </div>
          ) : null}
          {effective ? (
            <div className="space-y-1">
              <label className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                {t("settings.paramFormLayout")}
                <select
                  aria-label={t("settings.paramFormLayout")}
                  className="rounded border border-slate-200 px-2 py-1 text-sm"
                  value={normalizeFormLayout(effective.param_form_layout)}
                  onChange={(event) =>
                    setDraft({
                      ...effective,
                      param_form_layout: normalizeFormLayout(
                        event.target.value,
                      ),
                    })
                  }
                >
                  <option value="single">
                    {t("settings.paramFormLayoutSingle")}
                  </option>
                  <option value="double">
                    {t("settings.paramFormLayoutDouble")}
                  </option>
                </select>
              </label>
              <div className="text-xs text-slate-400">
                {t("settings.paramFormLayoutHint")}
              </div>
            </div>
          ) : null}
        </div>

        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="text-xs font-medium text-slate-500">
            {t("settings.calls.title")}
          </div>
          {effective ? (
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label={t("settings.calls.requestTimeout")}
                value={effective.request_timeout_secs}
                onChange={(value) =>
                  setDraft({ ...effective, request_timeout_secs: value })
                }
              />
              <NumberField
                label={t("settings.calls.connectTimeout")}
                value={effective.connect_timeout_secs}
                onChange={(value) =>
                  setDraft({ ...effective, connect_timeout_secs: value })
                }
              />
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={effective.auto_reconnect}
                  onChange={(e) =>
                    setDraft({ ...effective, auto_reconnect: e.target.checked })
                  }
                />
                {t("settings.calls.autoReconnect")}
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={effective.auto_refresh_on_list_changed}
                  onChange={(e) =>
                    setDraft({
                      ...effective,
                      auto_refresh_on_list_changed: e.target.checked,
                    })
                  }
                />
                {t("settings.calls.autoRefresh")}
              </label>
            </div>
          ) : (
            <div className="text-xs text-slate-400">{t("common.loading")}</div>
          )}
        </div>

        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="text-xs font-medium text-slate-500">
            {t("settings.retention.title")}
          </div>
          {effective ? (
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label={t("settings.retention.testCallDays")}
                value={effective.test_call_retention_days}
                onChange={(value) =>
                  setDraft({ ...effective, test_call_retention_days: value })
                }
              />
              <NumberField
                label={t("settings.retention.testCallMaxRows")}
                value={effective.test_call_max_rows}
                onChange={(value) =>
                  setDraft({ ...effective, test_call_max_rows: value })
                }
              />
              <NumberField
                label={t("settings.retention.testRunDays")}
                value={effective.test_run_retention_days}
                onChange={(value) =>
                  setDraft({ ...effective, test_run_retention_days: value })
                }
              />
              <NumberField
                label={t("settings.retention.testRunMaxRows")}
                value={effective.test_run_max_rows}
                onChange={(value) =>
                  setDraft({ ...effective, test_run_max_rows: value })
                }
              />
              <NumberField
                label={t("settings.retention.loadRunDays")}
                value={effective.load_run_retention_days}
                onChange={(value) =>
                  setDraft({ ...effective, load_run_retention_days: value })
                }
              />
              <NumberField
                label={t("settings.retention.loadRunMaxRows")}
                value={effective.load_run_max_rows}
                onChange={(value) =>
                  setDraft({ ...effective, load_run_max_rows: value })
                }
              />
            </div>
          ) : (
            <div className="text-xs text-slate-400">{t("common.loading")}</div>
          )}
        </div>

        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="text-xs font-medium text-slate-500">
            {t("settings.runtime.title")}
          </div>
          {appInfo.isLoading ? (
            <div className="text-xs text-slate-400">{t("common.loading")}</div>
          ) : appInfo.isError || !appInfo.data ? (
            <div className="text-xs text-red-500">
              {t("settings.runtime.appInfoFailed")}
            </div>
          ) : (
            <>
              <Row
                label={t("settings.runtime.runMode")}
                value={
                  appInfo.data.portable
                    ? t("settings.runtime.portableMode")
                    : appInfo.data.data_dir_source === "env"
                      ? t("settings.runtime.customDataDir")
                      : appInfo.data.data_dir_source === "fallback"
                        ? t("settings.runtime.fallbackDataDir")
                        : t("settings.runtime.installedMode")
                }
              />
              <Row
                label={t("settings.runtime.dataDir")}
                value={t("settings.runtime.dataDirValue", {
                  path: appInfo.data.data_dir,
                  source: dataDirSourceLabel(appInfo.data.data_dir_source),
                })}
              />
              <Row
                label={t("settings.runtime.logDir")}
                value={appInfo.data.log_dir}
              />
              <Row
                label={t("settings.runtime.configPath")}
                value={
                  appInfo.data.config_path ??
                  t("settings.runtime.configNotFound")
                }
              />
              <Row
                label={t("settings.runtime.configStatus")}
                value={configStatusLabel(appInfo.data.config_status)}
              />
              <Row
                label={t("settings.runtime.defaultServer")}
                value={appInfo.data.default_server_id ?? "-"}
              />
              <Row
                label={t("settings.runtime.autoConnect")}
                value={
                  appInfo.data.auto_connect
                    ? t("settings.runtime.autoConnectOn")
                    : t("settings.runtime.off")
                }
              />
              {appInfo.data.config_error ? (
                <div className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-600">
                  {appInfo.data.config_error}
                </div>
              ) : null}
              {appInfo.data.config_changed ? (
                <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-700">
                  {t("settings.runtime.configChangedWarning")}
                </div>
              ) : null}
              {appInfo.data.data_dir_source === "fallback" ? (
                <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-700">
                  {t("settings.runtime.fallbackWarning")}
                </div>
              ) : null}
              {appInfo.data.portable ? (
                <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-700">
                  {t("settings.runtime.portableWarningBefore")}
                  <code>data/mcptester.db</code>
                  {t("settings.runtime.portableWarningAfter")}
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="rounded border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-50 disabled:opacity-40"
                  disabled={reloadConfig.isPending}
                  onClick={() => reloadConfig.mutate()}
                >
                  {reloadConfig.isPending
                    ? t("settings.runtime.applying")
                    : t("settings.runtime.reapplyConfig")}
                </button>
                <button
                  type="button"
                  className="rounded border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-50"
                  onClick={() => {
                    void openDataDir().catch(() => {});
                  }}
                >
                  {t("settings.runtime.openDataDir")}
                </button>
                <button
                  type="button"
                  className="rounded border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-50"
                  onClick={() => {
                    void openConfigDir().catch(() => {});
                  }}
                >
                  {t("settings.runtime.openConfigLocation")}
                </button>
              </div>
              <div className="text-[11px] text-slate-400">
                {t("settings.runtime.reapplyHint")}
              </div>
            </>
          )}
        </div>

        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="text-xs font-medium text-slate-500">
            {t("settings.history.title")}
          </div>
          {effective ? (
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label={t("settings.history.retentionDays")}
                value={effective.history_retention_days}
                onChange={(value) =>
                  setDraft({ ...effective, history_retention_days: value })
                }
              />
              <NumberField
                label={t("settings.history.maxRows")}
                value={effective.history_max_rows}
                onChange={(value) =>
                  setDraft({ ...effective, history_max_rows: value })
                }
              />
              <NumberField
                label={t("settings.history.stderrBufferLines")}
                value={effective.stderr_buffer_lines}
                onChange={(value) =>
                  setDraft({ ...effective, stderr_buffer_lines: value })
                }
              />
              <NumberField
                label={t("settings.history.notificationBufferLines")}
                value={effective.notification_buffer_lines}
                onChange={(value) =>
                  setDraft({ ...effective, notification_buffer_lines: value })
                }
              />
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
            disabled={!effective || save.isPending}
            onClick={() => effective && save.mutate(effective)}
          >
            {t("settings.saveSettings")}
          </button>
          {notice ? (
            <span className="text-xs text-amber-600">{notice}</span>
          ) : null}
        </div>

        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <div className="text-xs font-medium text-slate-500">
            {t("settings.about.title")}
          </div>
          {appInfo.isLoading ? (
            <div className="text-slate-400">{t("common.loading")}</div>
          ) : appInfo.isError || !appInfo.data ? (
            <div className="text-red-500">{t("common.loadFailed")}</div>
          ) : (
            <>
              <Row
                label={t("settings.about.version")}
                value={`v${appInfo.data.version}`}
              />
              <Row
                label={t("settings.about.protocolVersions")}
                value={
                  appInfo.data.supported_protocol_versions.join(" / ") || "-"
                }
              />
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min = 0,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className="space-y-1 text-xs text-slate-600">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="w-24 shrink-0 text-slate-400">{label}</span>
      <span className="break-all text-slate-700">{value}</span>
    </div>
  );
}

function dataDirSourceLabel(source: string): string {
  switch (source) {
    case "env":
      return translate("settings.dataDirSource.env");
    case "portable":
      return translate("settings.dataDirSource.portable");
    case "fallback":
      return translate("settings.dataDirSource.fallback");
    default:
      return translate("settings.dataDirSource.user");
  }
}

function configStatusLabel(status: string): string {
  switch (status) {
    case "not_found":
      return translate("settings.configStatusValue.notFound");
    case "pending":
      return translate("settings.configStatusValue.pending");
    case "applied":
      return translate("settings.configStatusValue.applied");
    case "partial":
      return translate("settings.configStatusValue.partial");
    case "error":
      return translate("settings.configStatusValue.error");
    default:
      return status;
  }
}
