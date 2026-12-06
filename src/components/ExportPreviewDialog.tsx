/**
 * 导出预览弹窗（v0.1.1）：
 * JSON 预览（JsonViewer）→ 原生"保存到…"对话框 → 成功后 toast 提供"打开所在文件夹"。
 */

import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { JsonViewer } from "./JsonViewer";
import { translate, useT } from "../i18n";
import { toast } from "../stores/toast";

export function ExportPreviewDialog({
  title,
  defaultFilename,
  load,
  onSave,
  onClose,
  extra,
  filters,
  previewLimit = 1_000_000,
}: {
  title: string;
  defaultFilename: string;
  /** 生成预览内容；在挂载时捕获，切换内容请通过 key 重挂载 */
  load: () => Promise<string>;
  /** 写入用户选择路径（返回最终路径） */
  onSave: (path: string) => Promise<string>;
  onClose: () => void;
  /** 标题行附加内容（如格式选择） */
  extra?: React.ReactNode;
  /** 保存对话框过滤器；默认 JSON */
  filters?: { name: string; extensions: string[] }[];
  /** 预览字符上限；超出时截断展示，保存仍为完整内容 */
  previewLimit?: number;
}) {
  const { t, formatNumber } = useT();
  const [content, setContent] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // 通过 key 重挂载时重新捕获；不在 effect 内 setState，避免级联渲染。
  const [loadOnce] = useState(() => load);

  useEffect(() => {
    let cancelled = false;
    loadOnce()
      .then((text) => {
        if (!cancelled) setContent(text);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [loadOnce]);

  async function handleSave() {
    const path = await save({
      title,
      defaultPath: defaultFilename,
      filters: filters ?? [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) return; // 用户取消
    setSaving(true);
    try {
      const savedPath = await onSave(path);
      toast.success(t("servers.exportDialog.exported"), {
        message: savedPath,
        action: {
          label: t("servers.exportDialog.showInFolder"),
          run: () => {
            void revealItemInDir(savedPath);
          },
        },
      });
      onClose();
    } catch (error) {
      toast.fromError(error, translate("servers.exportDialog.failed"));
    } finally {
      setSaving(false);
    }
  }

  const previewText =
    content !== null && content.length > previewLimit
      ? content.slice(0, previewLimit)
      : content;
  const previewTruncated = content !== null && content.length > previewLimit;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-6"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-[720px] max-w-full flex-col rounded-lg bg-white p-4 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
          {extra}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
              disabled={saving || content === null}
              onClick={() => void handleSave()}
            >
              {saving
                ? t("servers.exportDialog.saving")
                : t("servers.exportDialog.saveTo")}
            </button>
            <button
              type="button"
              className="rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
              onClick={onClose}
            >
              {t("servers.exportDialog.cancel")}
            </button>
          </div>
        </div>

        <div className="mt-3 min-h-0 flex-1 overflow-hidden">
          {loadError ? (
            <div className="text-xs text-red-500">
              {t("servers.exportDialog.previewFailed")}
              {loadError}
            </div>
          ) : content === null ? (
            <div className="text-xs text-slate-400">
              {t("servers.exportDialog.generating")}
            </div>
          ) : (
            <div className="space-y-1">
              {previewTruncated ? (
                <div className="text-[11px] text-amber-600">
                  {t("servers.exportDialog.truncatedPrefix", {
                    limit: formatNumber(previewLimit),
                  })}
                </div>
              ) : null}
              <JsonViewer
                text={previewText ?? ""}
                defaultMode="text"
                contentClassName="max-h-[60vh] overflow-auto"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
