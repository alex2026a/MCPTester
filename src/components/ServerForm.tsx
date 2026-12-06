import { useId, useMemo, useState } from "react";
import { ErrorDetailDialog } from "./ErrorDetailDialog";
import { JsonViewer } from "./JsonViewer";
import { translate, useT } from "../i18n";
import type { MessageKey } from "../i18n/types";
import { toErrorInfo, type ErrorInfo } from "../lib/errors";
import {
  COMMON_HEADER_NAMES,
  mergeHeaders,
  parseHeaderLines,
} from "../lib/headers";
import { toast } from "../stores/toast";
import type { ConnectionTestReport } from "../api/servers";
import type {
  HttpConfig,
  KeyValue,
  OAuthConfig,
  OAuthParam,
  SecretInput,
  ServerConfig,
  ServerDraft,
  StdioConfig,
  TransportKind,
} from "../types/models";

type AuthMode = "none" | "header" | "oauth";

function isAuthorizationHeader(item: KeyValue): boolean {
  return item.key.trim().toLowerCase() === "authorization";
}

function initialAuthMode(initial?: ServerConfig | null): AuthMode {
  if (initial?.http?.oauth) return "oauth";
  if (initial?.http?.headers.some(isAuthorizationHeader)) return "header";
  return "none";
}

function parseScopes(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
}

/** 授权参数文本：一行一个 key=value；按第一个 = 切分，空行/# 注释忽略 */
function parseAuthorizeParams(text: string): {
  params: OAuthParam[];
  error: string | null;
} {
  const params: OAuthParam[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) {
      return {
        params: [],
        error: translate("servers.form.authorizeMissingFormat", { line }),
      };
    }
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (!key) {
      return {
        params: [],
        error: translate("servers.form.authorizeEmptyKey", { line }),
      };
    }
    const lower = key.toLowerCase();
    if (seen.has(lower)) {
      return {
        params: [],
        error: translate("servers.form.authorizeDuplicate", { key }),
      };
    }
    seen.add(lower);
    params.push({ key, value });
  }
  return { params, error: null };
}

function formatAuthorizeParams(params: OAuthParam[] | undefined): string {
  return (params ?? [])
    .map((param) => `${param.key}=${param.value}`)
    .join("\n");
}

const TRANSPORTS: { value: TransportKind; labelKey: MessageKey }[] = [
  { value: "stdio", labelKey: "servers.form.transportStdio" },
  { value: "streamable_http", labelKey: "servers.form.transportHttp" },
  { value: "sse", labelKey: "servers.form.transportSse" },
];

/** 本地地址未显式指定端口时给出提示（v0.1.2；对应真实案例：URL 漏写 :8000） */
function needsPortHint(url: string): boolean {
  const match = url.match(/^https?:\/\/([^/?#]+)/i);
  if (!match) return false;
  const hostPort = match[1];
  const host = hostPort.split(":")[0].toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1") return false;
  return !hostPort.includes(":");
}

/** 与后端 OAuth URL 校验保持一致：loopback 可用 http */
function isLoopbackHost(host: string): boolean {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

/** 非 loopback 的明文 HTTP URL（OAuth 默认不允许） */
function isInsecureHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && !isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

/** 键值行编辑器（env / headers 共用；可标记敏感）
 *
 * v0.1.2：敏感值若为掩码形态（`****`），输入框显示为空并以占位符提示
 * "已配置"——"留空 = 不修改"语义直观化，避免把掩码误当真实值或在其后追加输入。
 *
 * v0.6.1：支持常用名称补全与单行禁用（OAuth/none 模式禁用 Authorization）。
 */
function KeyValueEditor({
  items,
  onChange,
  placeholderKey,
  suggestions,
  isItemDisabled,
  disabledHint,
}: {
  items: KeyValue[];
  onChange: (items: KeyValue[]) => void;
  placeholderKey: string;
  suggestions?: string[];
  isItemDisabled?: (item: KeyValue) => boolean;
  disabledHint?: string;
}) {
  const { t } = useT();
  const listId = useId();
  return (
    <div className="space-y-1">
      {items.map((item, index) => {
        const masked = item.secret && (item.value ?? "").includes("****");
        const disabled = isItemDisabled?.(item) ?? false;
        const placeholder = item.secret
          ? masked
            ? t("servers.form.keyValueConfigured")
            : t("servers.form.keyValueSensitive")
          : t("servers.form.keyValueValue");
        return (
          <div key={index} className="space-y-1">
            <div className="flex items-center gap-2">
              <input
                className="w-40 rounded border border-slate-200 px-2 py-1 text-xs disabled:bg-slate-100 disabled:text-slate-400"
                placeholder={placeholderKey}
                list={suggestions ? listId : undefined}
                disabled={disabled}
                value={item.key}
                onChange={(e) => {
                  const next = [...items];
                  next[index] = { ...item, key: e.target.value };
                  onChange(next);
                }}
              />
              <input
                className="flex-1 rounded border border-slate-200 px-2 py-1 text-xs disabled:bg-slate-100 disabled:text-slate-400"
                placeholder={placeholder}
                disabled={disabled}
                value={masked ? "" : (item.value ?? "")}
                onChange={(e) => {
                  const next = [...items];
                  next[index] = { ...item, value: e.target.value };
                  onChange(next);
                }}
              />
              <label className="flex items-center gap-1 text-xs text-slate-500">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={item.secret}
                  onChange={(e) => {
                    const next = [...items];
                    next[index] = { ...item, secret: e.target.checked };
                    onChange(next);
                  }}
                />
                {t("servers.form.keyValueSensitiveLabel")}
              </label>
              {disabled ? null : (
                <button
                  type="button"
                  className="text-xs text-slate-400 hover:text-red-500"
                  onClick={() => onChange(items.filter((_, i) => i !== index))}
                >
                  {t("servers.form.keyValueDelete")}
                </button>
              )}
            </div>
            {disabled && disabledHint ? (
              <div className="text-[11px] text-amber-600">{disabledHint}</div>
            ) : null}
          </div>
        );
      })}
      <button
        type="button"
        className="text-xs text-slate-500 hover:underline"
        onClick={() =>
          onChange([...items, { key: "", value: "", secret: false }])
        }
      >
        {t("servers.form.keyValueAdd")}
      </button>
      {suggestions ? (
        <datalist id={listId}>
          {suggestions.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      ) : null}
    </div>
  );
}

/** 服务器表单（新建 / 编辑） */
export function ServerForm({
  initial,
  onSubmit,
  onCancel,
  onTest,
  submitting,
  plaintextCredentials,
}: {
  initial?: ServerConfig | null;
  onSubmit: (draft: ServerDraft) => void;
  onCancel: () => void;
  /** 测试连接（v0.1.1；未保存草稿可用） */
  onTest?: (draft: ServerDraft) => Promise<ConnectionTestReport>;
  submitting?: boolean;
  /** 便携模式或配置文件来源：凭据明文保存在本地数据库 */
  plaintextCredentials?: boolean;
}) {
  const { t } = useT();
  const [name, setName] = useState(initial?.name ?? "");
  const [transport, setTransport] = useState<TransportKind>(
    initial?.transport ?? "stdio",
  );
  const [pin, setPin] = useState(initial?.protocol_version_pin ?? "");
  const [stdio, setStdio] = useState<StdioConfig>(
    initial?.stdio ?? {
      command: "",
      args: [],
      env: [],
      cwd: null,
      shell_wrap: "resolve",
    },
  );
  const [http, setHttp] = useState<HttpConfig>(
    initial?.http ?? {
      url: "",
      headers: [],
      timeout_secs: null,
      allow_insecure_tls: false,
    },
  );
  const [argsText, setArgsText] = useState(
    (initial?.stdio?.args ?? []).join("\n"),
  );
  const [authMode, setAuthMode] = useState<AuthMode>(initialAuthMode(initial));
  const [scopesText, setScopesText] = useState(
    (initial?.http?.oauth?.scopes ?? []).join(" "),
  );
  const [clientId, setClientId] = useState(
    initial?.http?.oauth?.client_id ?? "",
  );
  const [clientSecret, setClientSecret] = useState("");
  const [clearClientSecret, setClearClientSecret] = useState(false);
  const [redirectUri, setRedirectUri] = useState(
    initial?.http?.oauth?.redirect_uri ?? "",
  );
  const [authorizationEndpoint, setAuthorizationEndpoint] = useState(
    initial?.http?.oauth?.authorization_endpoint ?? "",
  );
  const [tokenEndpoint, setTokenEndpoint] = useState(
    initial?.http?.oauth?.token_endpoint ?? "",
  );
  const [registrationEndpoint, setRegistrationEndpoint] = useState(
    initial?.http?.oauth?.registration_endpoint ?? "",
  );
  const [oauthIssuer, setOauthIssuer] = useState(
    initial?.http?.oauth?.issuer ?? "",
  );
  const [allowMissingIssuer, setAllowMissingIssuer] = useState(
    initial?.http?.oauth?.allow_missing_issuer ?? false,
  );
  const [allowInsecureHttp, setAllowInsecureHttp] = useState(
    initial?.http?.oauth?.allow_insecure_http ?? false,
  );
  const [authorizeParamsText, setAuthorizeParamsText] = useState(
    formatAuthorizeParams(initial?.http?.oauth?.authorize_params),
  );
  const [forwardHeadersToAuthServer, setForwardHeadersToAuthServer] = useState(
    initial?.http?.oauth?.forward_headers_to_auth_server ?? false,
  );
  const [clientMetadataUrl, setClientMetadataUrl] = useState(
    initial?.http?.oauth?.client_metadata_url ?? "",
  );
  const [tokenEndpointAuthMethod, setTokenEndpointAuthMethod] = useState(
    initial?.http?.oauth?.token_endpoint_auth_method ?? "",
  );
  const [revocationEndpoint, setRevocationEndpoint] = useState(
    initial?.http?.oauth?.revocation_endpoint ?? "",
  );
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testReport, setTestReport] = useState<ConnectionTestReport | null>(
    null,
  );
  const [testDetail, setTestDetail] = useState<ErrorInfo | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const pasteParsed = useMemo(() => parseHeaderLines(pasteText), [pasteText]);

  function applyPastedHeaders() {
    if (pasteParsed.items.length === 0) {
      toast.error(translate("servers.form.noHeaders"), {
        message: pasteParsed.errors[0] ?? undefined,
      });
      return;
    }
    const merged = mergeHeaders(http.headers, pasteParsed.items);
    setHttp({ ...http, headers: merged.headers });
    setPasteOpen(false);
    setPasteText("");
    toast.success(
      translate("servers.form.headersAdded", {
        added: merged.added,
        updated: merged.updated,
      }),
      {
        message:
          pasteParsed.errors.length > 0
            ? translate("servers.form.unparsed", {
                count: pasteParsed.errors.length,
              })
            : undefined,
      },
    );
  }

  /** 校验并构建草稿（保存 / 测试连接共用） */
  function buildDraft(): ServerDraft | null {
    setError(null);
    if (!name.trim()) {
      setError(translate("servers.form.nameRequired"));
      return null;
    }
    const isStdio = transport === "stdio";
    const isOauth = !isStdio && authMode === "oauth";
    if (isStdio && !stdio.command.trim()) {
      setError(translate("servers.form.commandRequired"));
      return null;
    }
    if (!isStdio && !http.url.startsWith("http")) {
      setError(translate("servers.form.urlPrefix"));
      return null;
    }
    if (isOauth && transport === "sse") {
      setError(translate("servers.form.oauthSse"));
      return null;
    }
    if (isOauth && !clientId.trim() && clientSecret.trim() === "") {
      // 允许 DCR；此处仅提示，不强制
    }

    // v0.6.1：secrets 必须基于 effectiveHeaders，避免 none/OAuth 模式提交一个
    // 配置里不存在的 Authorization secret（否则可能留下孤立 keyring 条目）。
    const effectiveHeaders =
      isStdio || authMode === "header"
        ? http.headers
        : http.headers.filter((item) => !isAuthorizationHeader(item));

    // v0.1.1：掩码值（含 "****"）视为"未修改"，按 keep 提交——
    // 防止把回显掩码误写回凭据库导致真实 token 丢失（见 01 文档根因 B）
    const secrets: SecretInput[] = [
      ...(isStdio ? stdio.env : effectiveHeaders)
        .filter((kv) => kv.secret || kv.value)
        .map((kv) => {
          const value = kv.value ?? "";
          const masked = value.includes("****");
          const action =
            !value || masked ? ("keep" as const) : ("replace" as const);
          return {
            kind: isStdio ? ("env" as const) : ("header" as const),
            key: kv.key,
            action,
            value: action === "replace" ? value : null,
          };
        }),
    ];
    if (isOauth) {
      secrets.push({
        kind: "oauth",
        key: "client_secret",
        action: clearClientSecret
          ? "clear"
          : clientSecret.trim()
            ? "replace"
            : "keep",
        value: clearClientSecret ? null : clientSecret.trim() || null,
      });
    } else if (initial?.http?.oauth) {
      // 从 OAuth 切回手工/无认证：清理旧客户端密钥
      secrets.push({
        kind: "oauth",
        key: "client_secret",
        action: "clear",
        value: null,
      });
    }

    const authorizeParams = parseAuthorizeParams(authorizeParamsText);
    if (isOauth && authorizeParams.error) {
      setError(authorizeParams.error);
      return null;
    }

    const oauth: OAuthConfig | null = isOauth
      ? {
          scopes: parseScopes(scopesText),
          client_id: clientId.trim() || null,
          client_secret: null,
          redirect_uri: redirectUri.trim() || null,
          authorization_endpoint: authorizationEndpoint.trim() || null,
          token_endpoint: tokenEndpoint.trim() || null,
          registration_endpoint: registrationEndpoint.trim() || null,
          issuer: oauthIssuer.trim() || null,
          allow_missing_issuer: allowMissingIssuer,
          allow_insecure_http: allowInsecureHttp,
          authorize_params: authorizeParams.params,
          forward_headers_to_auth_server: forwardHeadersToAuthServer,
          client_metadata_url: clientMetadataUrl.trim() || null,
          token_endpoint_auth_method: tokenEndpointAuthMethod || null,
          revocation_endpoint: revocationEndpoint.trim() || null,
        }
      : null;

    return {
      name: name.trim(),
      transport,
      stdio: isStdio
        ? {
            ...stdio,
            args: argsText
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.length > 0),
          }
        : null,
      http: isStdio ? null : { ...http, headers: effectiveHeaders, oauth },
      protocol_version_pin: pin.trim() ? pin.trim() : null,
      enabled: true,
      tags: [],
      secrets,
    };
  }

  function submit() {
    const draft = buildDraft();
    if (!draft) return;
    onSubmit(draft);
  }

  async function runTest() {
    if (!onTest) return;
    const draft = buildDraft();
    if (!draft) return;
    setTesting(true);
    setTestReport(null);
    try {
      const report = await onTest(draft);
      setTestReport(report);
    } catch (err) {
      toast.fromError(err, translate("servers.form.testFailedToast"));
    } finally {
      setTesting(false);
    }
  }

  const isStdio = transport === "stdio";
  const oauthSelected = !isStdio && authMode === "oauth";

  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
      {plaintextCredentials ? (
        <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-700">
          {t("servers.form.plaintextWarning")}
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-4">
        <label className="space-y-1 text-xs text-slate-600">
          {t("servers.form.name")}
          <input
            className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("servers.form.namePlaceholder")}
          />
        </label>
        <label className="space-y-1 text-xs text-slate-600">
          {t("servers.form.transport")}
          <select
            className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
            value={transport}
            onChange={(e) => {
              const next = e.target.value as TransportKind;
              setTransport(next);
              if (next === "stdio") setAuthMode("none");
              else if (next === "sse" && authMode === "oauth") {
                setAuthMode("header");
              }
            }}
          >
            {TRANSPORTS.map((item) => (
              <option key={item.value} value={item.value}>
                {t(item.labelKey)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {isStdio ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-4">
            <label className="space-y-1 text-xs text-slate-600">
              {t("servers.form.command")}
              <input
                className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
                value={stdio.command}
                onChange={(e) =>
                  setStdio({ ...stdio, command: e.target.value })
                }
                placeholder={t("servers.form.commandPlaceholder")}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-600">
              {t("servers.form.cwd")}
              <input
                className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
                value={stdio.cwd ?? ""}
                onChange={(e) =>
                  setStdio({ ...stdio, cwd: e.target.value || null })
                }
              />
            </label>
          </div>
          <label className="block space-y-1 text-xs text-slate-600">
            {t("servers.form.args")}
            <textarea
              className="h-20 w-full rounded border border-slate-200 p-2 font-mono text-xs"
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              placeholder={"-y\n@modelcontextprotocol/server-everything"}
            />
          </label>
          <div className="space-y-1 text-xs text-slate-600">
            {t("servers.form.env")}
            <KeyValueEditor
              items={stdio.env}
              onChange={(env) => setStdio({ ...stdio, env })}
              placeholderKey={t("servers.form.envPlaceholder")}
            />
          </div>
          <label className="space-y-1 text-xs text-slate-600">
            {t("servers.form.commandResolution")}
            <select
              className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
              value={stdio.shell_wrap}
              onChange={(e) =>
                setStdio({
                  ...stdio,
                  shell_wrap: e.target.value as StdioConfig["shell_wrap"],
                })
              }
            >
              <option value="resolve">{t("servers.form.resolve")}</option>
              <option value="cmd_shell">{t("servers.form.cmdShell")}</option>
              <option value="never">{t("servers.form.never")}</option>
            </select>
          </label>
        </div>
      ) : (
        <div className="space-y-3">
          <label className="block space-y-1 text-xs text-slate-600">
            {t("servers.form.endpointUrl")}
            <input
              className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
              value={http.url}
              onChange={(e) => setHttp({ ...http, url: e.target.value })}
              placeholder={t("servers.form.endpointPlaceholder")}
            />
          </label>
          {needsPortHint(http.url) ? (
            <div className="text-[11px] text-amber-600">
              {t("servers.form.portHint")}
            </div>
          ) : null}
          {oauthSelected &&
          isInsecureHttpUrl(http.url) &&
          !allowInsecureHttp ? (
            <div className="text-[11px] text-amber-600">
              {t("servers.form.oauthInsecureHint")}
            </div>
          ) : null}
          <label className="block space-y-1 text-xs text-slate-600">
            {t("servers.form.authMode")}
            <select
              className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
              value={authMode}
              onChange={(e) => {
                const mode = e.target.value as AuthMode;
                setAuthMode(mode);
                if (mode !== "oauth" && initial?.http?.oauth) {
                  setClearClientSecret(true);
                }
              }}
            >
              <option value="none">{t("servers.form.authNone")}</option>
              <option value="header">{t("servers.form.authHeader")}</option>
              <option value="oauth" disabled={transport === "sse"}>
                {t("servers.form.authOAuth")}
              </option>
            </select>
          </label>

          {authMode === "oauth" ? (
            <div className="space-y-3 rounded-lg border border-sky-200 bg-sky-50/40 p-3">
              <div className="grid grid-cols-2 gap-4">
                <label className="space-y-1 text-xs text-slate-600">
                  {t("servers.form.scopes")}
                  <input
                    className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
                    value={scopesText}
                    onChange={(e) => setScopesText(e.target.value)}
                    placeholder={t("servers.form.scopesPlaceholder")}
                  />
                </label>
                <label className="space-y-1 text-xs text-slate-600">
                  {t("servers.form.clientId")}
                  <input
                    className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <label className="space-y-1 text-xs text-slate-600">
                  {t("servers.form.redirectUri")}
                  <input
                    className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
                    value={redirectUri}
                    onChange={(e) => setRedirectUri(e.target.value)}
                    placeholder="http://127.0.0.1:33318/oauth/callback"
                  />
                </label>
                <label className="space-y-1 text-xs text-slate-600">
                  {t("servers.form.clientSecret")}
                  <input
                    type="password"
                    className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
                    value={clientSecret}
                    onChange={(e) => {
                      setClientSecret(e.target.value);
                      if (e.target.value) setClearClientSecret(false);
                    }}
                    placeholder={
                      initial?.http?.oauth?.client_secret
                        ? t("servers.form.clientSecretConfigured")
                        : t("servers.form.clientSecretOnly")
                    }
                    disabled={clearClientSecret}
                  />
                </label>
              </div>
              {initial?.http?.oauth?.client_secret ? (
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={clearClientSecret}
                    onChange={(e) => {
                      setClearClientSecret(e.target.checked);
                      if (e.target.checked) setClientSecret("");
                    }}
                  />
                  {t("servers.form.clearSecret")}
                </label>
              ) : null}
              {allowInsecureHttp ? (
                <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-700">
                  {t("servers.form.insecureAllowed")}
                </div>
              ) : null}
              <details className="rounded border border-slate-200 bg-white/70 px-2 py-1">
                <summary className="cursor-pointer text-xs text-slate-500">
                  {t("servers.form.advancedEndpoints")}
                </summary>
                <div className="mt-2 grid grid-cols-2 gap-3">
                  <label className="space-y-1 text-xs text-slate-600">
                    authorization_endpoint
                    <input
                      className="w-full rounded border border-slate-200 px-2 py-1 text-xs"
                      value={authorizationEndpoint}
                      onChange={(e) => setAuthorizationEndpoint(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1 text-xs text-slate-600">
                    token_endpoint
                    <input
                      className="w-full rounded border border-slate-200 px-2 py-1 text-xs"
                      value={tokenEndpoint}
                      onChange={(e) => setTokenEndpoint(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1 text-xs text-slate-600">
                    registration_endpoint
                    <input
                      className="w-full rounded border border-slate-200 px-2 py-1 text-xs"
                      value={registrationEndpoint}
                      onChange={(e) => setRegistrationEndpoint(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1 text-xs text-slate-600">
                    issuer
                    <input
                      className="w-full rounded border border-slate-200 px-2 py-1 text-xs"
                      value={oauthIssuer}
                      onChange={(e) => setOauthIssuer(e.target.value)}
                    />
                  </label>
                </div>
                <label className="mt-2 flex items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={allowMissingIssuer}
                    onChange={(e) => setAllowMissingIssuer(e.target.checked)}
                  />
                  {t("servers.form.allowMissingIssuer")}
                </label>
                <label className="mt-2 flex items-start gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={allowInsecureHttp}
                    onChange={(e) => setAllowInsecureHttp(e.target.checked)}
                  />
                  <span>{t("servers.form.allowInsecureHttp")}</span>
                </label>
                <p className="mt-1 text-[11px] text-slate-500">
                  {t("servers.form.privateIpHint")}
                </p>
              </details>
              <details className="rounded border border-slate-200 bg-white/70 px-2 py-1">
                <summary className="cursor-pointer text-xs text-slate-500">
                  {t("servers.form.advancedParams")}
                </summary>
                <label className="mt-2 block space-y-1 text-xs text-slate-600">
                  {t("servers.form.authorizeParams")}
                  <textarea
                    className="h-20 w-full resize-y rounded border border-slate-200 px-2 py-1 font-mono text-[11px]"
                    value={authorizeParamsText}
                    onChange={(e) => setAuthorizeParamsText(e.target.value)}
                    placeholder={t("servers.form.authorizeParamsPlaceholder")}
                  />
                </label>
                <label className="mt-2 flex items-start gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={forwardHeadersToAuthServer}
                    onChange={(e) =>
                      setForwardHeadersToAuthServer(e.target.checked)
                    }
                  />
                  <span>{t("servers.form.forwardHeaders")}</span>
                </label>
                <label className="mt-2 block space-y-1 text-xs text-slate-600">
                  {t("servers.form.cimd")}
                  <input
                    className="w-full rounded border border-slate-200 px-2 py-1 text-xs"
                    value={clientMetadataUrl}
                    onChange={(e) => setClientMetadataUrl(e.target.value)}
                    placeholder="https://client.example.com/oauth-client-metadata.json"
                  />
                </label>
                <label className="mt-2 block space-y-1 text-xs text-slate-600">
                  {t("servers.form.tokenAuthMethod")}
                  <select
                    className="w-full rounded border border-slate-200 px-2 py-1 text-xs"
                    value={tokenEndpointAuthMethod}
                    onChange={(e) => setTokenEndpointAuthMethod(e.target.value)}
                  >
                    <option value="">{t("servers.form.tokenAuthDefault")}</option>
                    <option value="client_secret_basic">
                      client_secret_basic
                    </option>
                    <option value="client_secret_post">
                      client_secret_post
                    </option>
                    <option value="none">{t("servers.form.tokenAuthNone")}</option>
                  </select>
                </label>
                <label className="mt-2 block space-y-1 text-xs text-slate-600">
                  {t("servers.form.revocation")}
                  <input
                    className="w-full rounded border border-slate-200 px-2 py-1 text-xs"
                    value={revocationEndpoint}
                    onChange={(e) => setRevocationEndpoint(e.target.value)}
                    placeholder="https://auth.example.com/revoke"
                  />
                </label>
                <p className="mt-1 text-[11px] text-slate-500">
                  {t("servers.form.switchRegistrationHint")}
                </p>
              </details>
              <p className="text-[11px] text-slate-500">
                {t("servers.form.oauthHeaderHint")}
              </p>
            </div>
          ) : null}

          <div className="space-y-2 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-2">
              <span>{t("servers.form.headers")}</span>
              <button
                type="button"
                className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                onClick={() => setPasteOpen((value) => !value)}
              >
                {pasteOpen
                  ? t("servers.form.collapsePaste")
                  : t("servers.form.paste")}
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              {t("servers.form.headersHint")}
            </p>
            {authMode !== "header" ? (
              <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-700">
                {t("servers.form.authNotSent")}
              </div>
            ) : null}
            {pasteOpen ? (
              <div className="space-y-1 rounded border border-slate-200 bg-slate-50 p-2">
                <textarea
                  aria-label={t("servers.form.pasteAria")}
                  className="h-28 w-full rounded border border-slate-200 p-2 font-mono text-xs"
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder={
                    "Authorization: Bearer xxx\nX-Api-Key: abc\n-H 'X-Trace: 1'"
                  }
                />
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                  <span>
                    {t("servers.form.parseSummary", {
                      count: pasteParsed.items.length,
                    })}
                  </span>
                  {pasteParsed.errors.length > 0 ? (
                    <span className="text-red-500">
                      {t("servers.form.errors", {
                        count: pasteParsed.errors.length,
                      })}
                    </span>
                  ) : null}
                  {pasteParsed.warnings.length > 0 ? (
                    <span className="text-amber-600">
                      {t("servers.form.warnings", {
                        count: pasteParsed.warnings.length,
                      })}
                    </span>
                  ) : null}
                  {pasteParsed.ignored > 0 ? (
                    <span>
                      {t("servers.form.ignored", {
                        count: pasteParsed.ignored,
                      })}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="ml-auto rounded bg-slate-800 px-2 py-1 text-[11px] text-white hover:bg-slate-700 disabled:opacity-50"
                    disabled={pasteParsed.items.length === 0}
                    onClick={applyPastedHeaders}
                  >
                    {t("servers.form.parseAdd")}
                  </button>
                  <button
                    type="button"
                    className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50"
                    onClick={() => {
                      setPasteOpen(false);
                      setPasteText("");
                    }}
                  >
                    {t("servers.form.cancel")}
                  </button>
                </div>
                {pasteParsed.errors.length > 0 ? (
                  <ul className="space-y-0.5 text-[11px] text-red-500">
                    {pasteParsed.errors.map((error) => (
                      <li key={error}>{error}</li>
                    ))}
                  </ul>
                ) : null}
                {pasteParsed.warnings.length > 0 ? (
                  <ul className="space-y-0.5 text-[11px] text-amber-600">
                    {pasteParsed.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            <KeyValueEditor
              items={http.headers}
              onChange={(headers) => setHttp({ ...http, headers })}
              placeholderKey={t("servers.form.headerPlaceholder")}
              suggestions={COMMON_HEADER_NAMES}
              isItemDisabled={(item) =>
                authMode !== "header" && isAuthorizationHeader(item)
              }
              disabledHint={t("servers.form.disabledHint")}
            />
            <p className="text-[11px] text-slate-500">
              {authMode === "oauth"
                ? t("servers.form.oauthHeaderHint")
                : t("servers.form.sensitiveHint")}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <label className="space-y-1 text-xs text-slate-600">
              {t("servers.form.timeoutOverride")}
              <input
                type="number"
                className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
                value={http.timeout_secs ?? ""}
                onChange={(e) =>
                  setHttp({
                    ...http,
                    timeout_secs: e.target.value
                      ? Number(e.target.value)
                      : null,
                  })
                }
              />
            </label>
            <label className="flex items-center gap-2 self-end text-xs text-slate-600">
              <input
                type="checkbox"
                checked={http.allow_insecure_tls}
                onChange={(e) =>
                  setHttp({ ...http, allow_insecure_tls: e.target.checked })
                }
              />
              {t("servers.form.allowInsecureTls")}
            </label>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <label className="space-y-1 text-xs text-slate-600">
          {t("servers.form.protocolVersion")}
          <select
            className="w-full rounded border border-slate-200 px-2 py-1 text-sm"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          >
            <option value="">{t("servers.form.autoNegotiate")}</option>
            <option value="2026-07-28">
              {t("servers.form.modernVersion")}
            </option>
            <option value="2025-11-25">
              {t("servers.form.legacyVersion")}
            </option>
          </select>
        </label>
      </div>

      {error ? <div className="text-xs text-red-500">{error}</div> : null}

      {testReport ? (
        <div
          className={`space-y-2 rounded-lg border p-3 ${
            testReport.ok
              ? "border-emerald-200 bg-emerald-50"
              : "border-red-200 bg-red-50"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={testReport.ok ? "text-emerald-700" : "text-red-600"}
            >
              {testReport.ok
                ? t("servers.form.testPassed")
                : t("servers.form.testFailed")}
            </span>
            {testReport.ok && testReport.handshake ? (
              <span className="text-slate-500">
                {t("servers.form.testHandshake", {
                  name: testReport.handshake.server_name,
                  version: testReport.handshake.server_version,
                  protocol: testReport.handshake.protocol_version,
                  generation:
                    testReport.handshake.lifecycle === "modern"
                      ? t("servers.generation.modern")
                      : t("servers.generation.legacy"),
                  tools: testReport.tool_count,
                  resources: testReport.resource_count,
                  templates: testReport.template_count,
                  prompts: testReport.prompt_count,
                })}
              </span>
            ) : null}
            {!testReport.ok && testReport.error ? (
              <button
                type="button"
                className="rounded border border-red-200 bg-white px-2 py-0.5 text-red-600 hover:bg-red-50"
                onClick={() => setTestDetail(toErrorInfo(testReport.error))}
              >
                {t("servers.form.viewDetails")}
              </button>
            ) : null}
          </div>
          <ul className="space-y-1">
            {testReport.steps.map((step) => (
              <li key={step.name} className="flex items-start gap-2 text-xs">
                <span className={step.ok ? "text-emerald-600" : "text-red-500"}>
                  {step.ok ? "✓" : "✗"}
                </span>
                <span className="w-28 shrink-0 text-slate-700">
                  {step.name}
                </span>
                <span className="w-14 shrink-0 text-slate-400">
                  {step.elapsed_ms}ms
                </span>
                <span className="min-w-0 break-all text-slate-500">
                  {step.detail}
                </span>
              </li>
            ))}
          </ul>
          {testReport.wire.length > 0 ? (
            <details className="rounded border border-slate-200 bg-white/70 px-2 py-1">
              <summary className="cursor-pointer text-xs text-slate-500">
                {t("servers.form.wireFrames", {
                  count: testReport.wire.length,
                })}
              </summary>
              <div className="mt-2 max-h-64 overflow-auto">
                <JsonViewer value={testReport.wire} defaultMode="tree" />
              </div>
            </details>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <button
          type="button"
          className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
          onClick={submit}
          disabled={submitting || testing}
        >
          {submitting ? t("servers.form.saving") : t("servers.form.save")}
        </button>
        {onTest ? (
          <button
            type="button"
            className="rounded border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            onClick={() => void runTest()}
            disabled={testing || submitting}
          >
            {testing
              ? t("servers.form.testing")
              : t("servers.form.testConnection")}
          </button>
        ) : null}
        <button
          type="button"
          className="rounded border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
          onClick={onCancel}
        >
          {t("servers.form.cancel")}
        </button>
        <span className="text-[11px] text-slate-400">
          {t("servers.form.testHint")}
        </span>
      </div>

      {testDetail ? (
        <ErrorDetailDialog
          info={testDetail}
          onClose={() => setTestDetail(null)}
        />
      ) : null}
    </div>
  );
}
