/** 应用内确认对话框（v0.8.0）：Tauri ask + 本地化按钮，替代 window.confirm。 */

import { ask } from "@tauri-apps/plugin-dialog";
import { translate } from "../i18n";

export async function confirmAction(message: string): Promise<boolean> {
  return ask(message, {
    title: translate("common.confirm"),
    okLabel: translate("common.ok"),
    cancelLabel: translate("common.cancel"),
  });
}
