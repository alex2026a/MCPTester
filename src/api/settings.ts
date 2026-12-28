import { invoke } from "@tauri-apps/api/core";
import type { FormLayout } from "../lib/schema";

export interface Settings {
  /** 界面语言；en-US / zh-CN */
  locale: string;
  request_timeout_secs: number;
  connect_timeout_secs: number;
  history_retention_days: number;
  history_max_rows: number;
  stderr_buffer_lines: number;
  notification_buffer_lines: number;
  auto_reconnect: boolean;
  auto_refresh_on_list_changed: boolean;
  test_call_retention_days: number;
  test_call_max_rows: number;
  test_run_retention_days: number;
  test_run_max_rows: number;
  load_run_retention_days: number;
  load_run_max_rows: number;
  /** 接口页最近使用条数；0 = 关闭，最大 50 */
  explorer_recent_limit: number;
  /** 接口页输入参数时是否提示历史值（默认开启） */
  param_history_enabled: boolean;
  /** 接口页参数表单布局：single 单列 / double 短参数两列并排 */
  param_form_layout: FormLayout;
}

export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

export function updateSettings(settings: Settings): Promise<Settings> {
  return invoke<Settings>("update_settings", { settings });
}

/** 持久化界面语言；后端严格校验 en-US / zh-CN。 */
export function persistLocale(locale: string): Promise<Settings> {
  return invoke<Settings>("set_locale", { locale });
}
