import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  createTestSuite,
  updateTestSuite,
} from "../../api/tests";
import { translate, useT } from "../../i18n";
import { toast } from "../../stores/toast";
import type { ServerSummary } from "../../types/models";
import type { TestSuiteSummary } from "../../types/testing";

interface Props {
  servers: ServerSummary[];
  suite?: TestSuiteSummary;
  defaultServerId: string;
  onClose: () => void;
  onSaved: (suiteId: string) => void;
}

/** 新建/编辑套件。编辑时不允许改服务器（服务器变更走 rebind，且仅空套件）。 */
export function SuiteDialog({
  servers,
  suite,
  defaultServerId,
  onClose,
  onSaved,
}: Props) {
  const { t } = useT();
  const editing = Boolean(suite);
  const [name, setName] = useState(suite?.name ?? "");
  const [description, setDescription] = useState("");
  const [serverId, setServerId] = useState(suite?.server_id ?? defaultServerId);
  const [tags, setTags] = useState("");

  const save = useMutation({
    mutationFn: async () => {
      if (editing && suite) {
        return updateTestSuite(suite.id, { name, description, tags: splitTags(tags) });
      }
      return createTestSuite({
        name,
        description,
        server_id: serverId,
        tags: splitTags(tags),
      });
    },
    onSuccess: (saved) => {
      toast.success(
        translate(
          editing ? "suiteDialog.updated" : "suiteDialog.created",
        ),
      );
      onSaved(saved.id);
      onClose();
    },
    onError: (error) =>
      toast.fromError(error, translate("suiteDialog.saveFailed")),
  });

  return (
    <Modal
      title={
        editing ? t("suiteDialog.editTitle") : t("suiteDialog.newTitle")
      }
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        <Field label={t("suiteDialog.name")}>
          <input
            className="w-full rounded border border-slate-200 px-2 py-1.5"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("suiteDialog.namePlaceholder")}
          />
        </Field>
        <Field label={t("suiteDialog.description")}>
          <textarea
            className="h-20 w-full rounded border border-slate-200 px-2 py-1.5"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={t("suiteDialog.optional")}
          />
        </Field>
        <Field label={t("suiteDialog.server")}>
          <select
            className="w-full rounded border border-slate-200 px-2 py-1.5 disabled:bg-slate-50"
            value={serverId}
            disabled={editing}
            onChange={(event) => setServerId(event.target.value)}
          >
            <option value="">{t("suiteDialog.selectServer")}</option>
            {servers.map((server) => (
              <option key={server.id} value={server.id}>
                {server.name}
              </option>
            ))}
          </select>
          {editing ? (
            <p className="mt-1 text-[11px] text-slate-400">
              {t("suiteDialog.boundHint")}
            </p>
          ) : null}
        </Field>
        <Field label={t("suiteDialog.tags")}>
          <input
            className="w-full rounded border border-slate-200 px-2 py-1.5"
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            placeholder="smoke, filesystem"
          />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            className="rounded border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-50"
            onClick={onClose}
          >
            {t("suiteDialog.cancel")}
          </button>
          <button
            type="button"
            className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
            disabled={save.isPending || !name.trim() || (!editing && !serverId)}
            onClick={() => save.mutate()}
          >
            {save.isPending
              ? t("suiteDialog.saving")
              : t("suiteDialog.save")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
  xwide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  xwide?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-slate-900/30 p-6">
      <div
        className={`flex max-h-[calc(100vh-3rem)] w-full flex-col overflow-hidden rounded-lg bg-white shadow-xl ${
          xwide ? "max-w-[min(92vw,1400px)]" : wide ? "max-w-5xl" : "max-w-xl"
        }`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
          <h3 className="text-base font-semibold text-slate-800">{title}</h3>
          <button
            type="button"
            className="rounded px-2 py-1 text-sm text-slate-400 hover:bg-slate-100"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
          {children}
        </div>
        {footer ? (
          <div className="shrink-0 border-t border-slate-100 bg-white px-4 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-slate-500">{label}</span>
      {children}
    </label>
  );
}

function splitTags(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
