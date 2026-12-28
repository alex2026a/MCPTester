/**
 * 核心 DTO 的前端类型夹具。
 *
 * 与 `src-tauri/tests/contract_fixtures.rs` 生成的 JSON 快照对应；
 * `satisfies` 由 `tsc`（`pnpm build` / `pnpm exec tsc`）检查，Vitest 不做类型检查。
 */

import type {
  CallRecord,
  CallRecordSummary,
  ServerConfig,
  ServerSummary,
} from "../../../types/models";

export const serverSummaryFixture = {
  id: "srv-1",
  name: "Demo Server",
  transport: "streamable_http",
  enabled: true,
  tags: ["demo", "http"],
  origin: { source: "config", key: "demo" },
  oauth: {
    configured: true,
    authorized: false,
    refreshable: false,
    scopes: ["tools.read"],
    expires_at: "2026-01-02T04:05:06Z",
    allow_insecure_http: false,
    required_scope: "tools.write",
    step_up_required: true,
  },
  last_connected_at: "2026-01-02T03:04:05Z",
  state: {
    state: "ready",
    handshake: {
      server_name: "demo",
      server_version: "1.0.0",
      protocol_version: "2026-07-28",
      lifecycle: "modern",
      capabilities: { tools: { listChanged: true } },
      instructions: "Use tools carefully.",
    },
  },
} satisfies ServerSummary;

export const serverConfigFixture = {
  id: "srv-1",
  name: "Demo Server",
  transport: "stdio",
  stdio: {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem"],
    env: [{ key: "DEMO_ENV", value: "1", secret: false }],
    cwd: "D:\\demo",
    shell_wrap: "never",
  },
  http: null,
  protocol_version_pin: "2025-11-25",
  enabled: true,
  tags: [],
  created_at: "2026-01-02T03:04:05Z",
  updated_at: "2026-01-02T03:04:06Z",
  last_connected_at: null,
} satisfies ServerConfig;

export const callRecordFixture = {
  id: "call-1",
  server_id: "srv-1",
  server_name: "Demo Server",
  method: "tools_call",
  target: "echo",
  params: { text: "hello" },
  result: { content: [{ type: "text", text: "hello" }] },
  error: null,
  status: "ok",
  duration_ms: 42,
  protocol_version: "2026-07-28",
  transport: "stdio",
  truncated: false,
  size_bytes: 128,
  origin: "manual",
  created_at: "2026-01-02T03:04:05Z",
} satisfies CallRecord;

export const callRecordSummaryFixture = {
  id: "call-1",
  server_id: "srv-1",
  server_name: "Demo Server",
  method: "tools_call",
  target: "echo",
  status: "ok",
  duration_ms: 42,
  size_bytes: 128,
  truncated: false,
  origin: "manual",
  created_at: "2026-01-02T03:04:05Z",
} satisfies CallRecordSummary;
