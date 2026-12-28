/**
 * 测试报告文案（v0.2.2 / v0.8.0 i18n）
 *
 * 运行状态与用例状态分开维护；状态名、颜色、失败分类、跳过原因与错误标签
 * 由 Reports / RunCaseDetail 共用。所有 label 均为函数，避免语言切换后不刷新。
 */

import { translate } from "../../i18n";
import type { MessageKey } from "../../i18n/types";
import type { CallError } from "../../types/models";
import type {
  FailureKind,
  TestRunCaseStatus,
  TestRunStatus,
} from "../../types/testing";

export const RUN_STATUS_CLASS: Record<TestRunStatus, string> = {
  running: "text-sky-600",
  completed: "text-emerald-600",
  failed: "text-red-600",
  canceled: "text-slate-500",
  interrupted: "text-amber-600",
};

const RUN_STATUS_KEY: Record<TestRunStatus, MessageKey> = {
  running: "labels.run.running",
  completed: "labels.run.completed",
  failed: "labels.run.failed",
  canceled: "labels.run.canceled",
  interrupted: "labels.run.interrupted",
};

export function runStatusLabel(status: TestRunStatus): string {
  return translate(RUN_STATUS_KEY[status] ?? "labels.run.failed");
}

export const CASE_STATUS_CLASS: Record<TestRunCaseStatus, string> = {
  passed: "text-emerald-600",
  failed: "text-red-600",
  warning: "text-amber-600",
  skipped: "text-slate-400",
  error: "text-red-700",
  canceled: "text-slate-500",
};

const CASE_STATUS_KEY: Record<TestRunCaseStatus, MessageKey> = {
  passed: "labels.case.passed",
  failed: "labels.case.failed",
  warning: "labels.case.warning",
  skipped: "labels.case.skipped",
  error: "labels.case.error",
  canceled: "labels.case.canceled",
};

export function caseStatusLabel(status: TestRunCaseStatus): string {
  return translate(CASE_STATUS_KEY[status] ?? "labels.case.error");
}

export const CASE_STATUS_VALUES: TestRunCaseStatus[] = [
  "passed",
  "failed",
  "warning",
  "skipped",
  "error",
  "canceled",
];

const FAILURE_KIND_KEY: Record<FailureKind, MessageKey> = {
  assertion_failed: "labels.failure.assertionFailed",
  invalid_input_accepted: "labels.failure.invalidInputAccepted",
  protocol_error: "labels.failure.protocolError",
  tool_error_unexpected: "labels.failure.toolErrorUnexpected",
  transport_error: "labels.failure.transportError",
  timeout: "labels.failure.timeout",
  server_unhealthy: "labels.failure.serverUnhealthy",
  case_invalid: "labels.failure.caseInvalid",
  input_required: "labels.failure.inputRequired",
  unknown: "labels.failure.unknown",
};

export function failureKindLabel(kind: FailureKind | string): string {
  return translate(
    FAILURE_KIND_KEY[kind as FailureKind] ?? "labels.failure.unknown",
  );
}

const STOP_REASON_KEY: Record<string, MessageKey> = {
  canceled: "labels.stopReason.canceled",
  stop_on_failure: "labels.stopReason.stopOnFailure",
  server_unhealthy: "labels.stopReason.serverUnhealthy",
  server_unavailable: "labels.stopReason.serverUnavailable",
};

/** 运行停止原因（未知代码回退原码） */
export function stopReasonLabel(reason?: string | null): string {
  if (!reason) return "";
  const key = STOP_REASON_KEY[reason];
  return key ? translate(key) : reason;
}

const SKIP_REASON_KEY: Record<string, MessageKey> = {
  disabled: "labels.skip.disabled",
  write_not_allowed: "labels.skip.writeNotAllowed",
  unknown_not_allowed: "labels.skip.unknownNotAllowed",
  destructive_not_allowed: "labels.skip.destructiveNotAllowed",
  target_missing: "labels.skip.targetMissing",
  after_cancel: "labels.skip.afterCancel",
  after_failure: "labels.skip.afterFailure",
  server_unhealthy: "labels.skip.serverUnhealthy",
  skipped: "labels.skip.skipped",
};

export function skipReasonLabel(reason?: string | null): string {
  if (!reason) return translate("labels.skip.skipped");
  return translate(SKIP_REASON_KEY[reason] ?? "labels.skip.unknownReason");
}

export function callErrorLabel(error: CallError): string {
  switch (error.kind) {
    case "timeout":
      return translate("labels.callError.timeout");
    case "rpc_error":
      return error.code !== undefined && error.code !== null
        ? translate("labels.callError.rpcWithCode", { code: error.code })
        : translate("labels.callError.rpc");
    case "transport_closed":
      return translate("labels.callError.transportClosed");
    case "http_status":
      return error.status !== undefined && error.status !== null
        ? translate("labels.callError.httpStatusWithCode", {
            status: error.status,
          })
        : translate("labels.callError.httpStatusWithCode", { status: "?" });
    case "protocol_error":
      return translate("labels.callError.protocolError");
    case "validation":
      return translate("labels.callError.validation");
    case "capability_missing":
      return translate("labels.callError.capabilityMissing");
    case "input_required":
      return translate("labels.callError.inputRequired");
    case "input_timeout":
      return translate("labels.callError.inputTimeout");
    case "input_unsupported":
      return translate("labels.callError.inputUnsupported");
    case "input_invalid":
      return translate("labels.callError.inputInvalid");
    case "input_rounds_exceeded":
      return translate("labels.callError.inputRoundsExceeded");
    case "task_unsupported":
      return translate("labels.callError.taskUnsupported");
    case "internal":
      return translate("labels.callError.internal");
    default:
      return error.kind;
  }
}
