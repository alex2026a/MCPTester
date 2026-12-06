/** 写入系统剪贴板；不可用时抛出可读错误（Tauri WebView 与浏览器共用）。 */
import { translate } from "../i18n";

export async function writeClipboardText(text: string): Promise<void> {
  const clipboard = navigator.clipboard;
  if (!clipboard?.writeText) {
    throw new Error(translate("clipboard.unsupported"));
  }
  await clipboard.writeText(text);
}
