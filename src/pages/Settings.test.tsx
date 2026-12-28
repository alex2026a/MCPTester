import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SettingsPage } from "./Settings";
import * as appApi from "../api/app";
import * as interfaceUsageApi from "../api/interfaceUsage";
import * as settingsApi from "../api/settings";
import { confirmAction } from "../lib/confirm";
import { applyLocale, useLocaleStore } from "../stores/locale";
import { useToastStore } from "../stores/toast";

vi.mock("../api/settings", async () => {
  const actual =
    await vi.importActual<typeof import("../api/settings")>("../api/settings");
  return {
    ...actual,
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    persistLocale: vi.fn(),
  };
});

vi.mock("../api/app", async () => {
  const actual =
    await vi.importActual<typeof import("../api/app")>("../api/app");
  return {
    ...actual,
    getAppInfo: vi.fn(),
    openDataDir: vi.fn(),
    openConfigDir: vi.fn(),
    reloadBootstrapConfig: vi.fn(),
  };
});

vi.mock("../api/interfaceUsage", async () => {
  const actual = await vi.importActual<typeof import("../api/interfaceUsage")>(
    "../api/interfaceUsage",
  );
  return {
    ...actual,
    clearInterfaceUsage: vi.fn(),
  };
});

vi.mock("../lib/confirm", () => ({
  confirmAction: vi.fn(),
}));

const settings: settingsApi.Settings = {
  locale: "zh-CN",
  request_timeout_secs: 30,
  connect_timeout_secs: 15,
  history_retention_days: 30,
  history_max_rows: 10000,
  stderr_buffer_lines: 2000,
  notification_buffer_lines: 1000,
  auto_reconnect: true,
  auto_refresh_on_list_changed: true,
  test_call_retention_days: 30,
  test_call_max_rows: 5000,
  test_run_retention_days: 90,
  test_run_max_rows: 100,
  load_run_retention_days: 30,
  load_run_max_rows: 50,
  explorer_recent_limit: 10,
  param_history_enabled: true,
  param_form_layout: "single",
};

const appInfo = {
  version: "0.8.3",
  data_dir: "C:\\data",
  log_dir: "C:\\logs",
  supported_protocol_versions: ["2026-07-28"],
  portable: false,
  data_dir_source: "appdata",
  config_path: null,
  config_status: "not_found",
  config_error: null,
  config_changed: false,
  default_server_id: null,
  auto_connect: false,
};

function renderSettings() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(settingsApi.getSettings).mockResolvedValue(settings);
  vi.mocked(appApi.getAppInfo).mockResolvedValue(appInfo);
  vi.mocked(settingsApi.updateSettings).mockResolvedValue(settings);
  vi.mocked(settingsApi.persistLocale).mockReset();
  vi.mocked(interfaceUsageApi.clearInterfaceUsage).mockReset();
  vi.mocked(confirmAction).mockReset();
  useToastStore.setState({ toasts: [] });
  applyLocale("zh-CN");
});

describe("Settings language switch", () => {
  it("切换成功后调用 persistLocale 并更新 store", async () => {
    vi.mocked(settingsApi.persistLocale).mockResolvedValue({
      ...settings,
      locale: "en-US",
    });
    renderSettings();

    const select = await screen.findByLabelText("界面语言");
    await userEvent.selectOptions(select, "en-US");

    expect(settingsApi.persistLocale).toHaveBeenCalledWith("en-US");
    await waitFor(() => expect(useLocaleStore.getState().locale).toBe("en-US"));
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("最近使用条数取整并限制在 0–50", async () => {
    renderSettings();

    const input = await screen.findByLabelText("接口页最近使用条数");
    await userEvent.clear(input);
    await userEvent.type(input, "3.5");
    expect(input).toHaveValue(3);

    await userEvent.clear(input);
    await userEvent.type(input, "51");
    expect(input).toHaveValue(50);
  });

  it("参数历史值开关默认开启，可关闭并随设置保存", async () => {
    renderSettings();

    const checkbox = await screen.findByLabelText("输入参数时提示历史值");
    expect(checkbox).toBeChecked();
    await userEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() =>
      expect(settingsApi.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ param_history_enabled: false }),
      ),
    );
  });

  it("参数布局可选择双列并随设置保存", async () => {
    renderSettings();

    const select = await screen.findByLabelText("参数布局");
    expect(select).toHaveValue("single");
    await userEvent.selectOptions(select, "double");
    expect(select).toHaveValue("double");

    await userEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() =>
      expect(settingsApi.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ param_form_layout: "double" }),
      ),
    );
  });

  it("清空最近使用需要确认，成功后提示条数", async () => {
    vi.mocked(confirmAction).mockResolvedValue(true);
    vi.mocked(interfaceUsageApi.clearInterfaceUsage).mockResolvedValue(3);
    renderSettings();

    await userEvent.click(
      await screen.findByRole("button", { name: "清空最近使用" }),
    );

    await waitFor(() =>
      expect(interfaceUsageApi.clearInterfaceUsage).toHaveBeenCalledWith(null),
    );
    expect(confirmAction).toHaveBeenCalled();
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((item) => item.title.includes("已清空 3 条")),
      ).toBe(true),
    );
  });

  it("取消确认时不调用清空", async () => {
    vi.mocked(confirmAction).mockResolvedValue(false);
    renderSettings();

    await userEvent.click(
      await screen.findByRole("button", { name: "清空最近使用" }),
    );

    expect(confirmAction).toHaveBeenCalled();
    expect(interfaceUsageApi.clearInterfaceUsage).not.toHaveBeenCalled();
  });

  it("清空失败时提示错误", async () => {
    vi.mocked(confirmAction).mockResolvedValue(true);
    vi.mocked(interfaceUsageApi.clearInterfaceUsage).mockRejectedValue(
      new Error("clear failed"),
    );
    renderSettings();

    await userEvent.click(
      await screen.findByRole("button", { name: "清空最近使用" }),
    );

    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((item) => item.title === "清空最近使用失败"),
      ).toBe(true),
    );
  });

  it("切换失败后回滚 store 与 html lang", async () => {
    vi.mocked(settingsApi.persistLocale).mockRejectedValue(
      new Error("persist failed"),
    );
    renderSettings();

    const select = await screen.findByLabelText("界面语言");
    await userEvent.selectOptions(select, "en-US");

    await waitFor(() => expect(useLocaleStore.getState().locale).toBe("zh-CN"));
    expect(document.documentElement.lang).toBe("zh-CN");
  });
});
