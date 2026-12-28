//! 期望判定与断言求值（纯函数）。

use regex::Regex;
use serde_json::{Map, Value, json};

use crate::i18n::{self, Locale};
use crate::mcp::error::CallError;
use crate::mcp::models::{CallMethod, CallRecord, CallStatus};

use super::models::{
    AssertionKind, AssertionResult, AssertionSeverity, FailureKind, TestAssertion, TestExpect,
    TestOutcome, TestRunCaseStatus,
};
use super::schema;

/// 实际结果分类。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActualOutcome {
    Success,
    ToolError,
    RpcError,
    Timeout,
    TransportError,
    Canceled,
    InputRequired,
}

/// 断言求值结果。
#[derive(Debug, Clone)]
pub struct Evaluation {
    pub status: TestRunCaseStatus,
    pub failure_kind: Option<FailureKind>,
    pub assertions: Vec<AssertionResult>,
    pub message: Option<String>,
}

/// 判定期望 + 断言。
pub fn evaluate(
    expect: &TestExpect,
    assertions: &[TestAssertion],
    record: &CallRecord,
    output_schema: Option<&Value>,
    locale: Locale,
) -> Evaluation {
    let actual = classify(record);
    if matches!(actual, ActualOutcome::Timeout) {
        return Evaluation {
            status: TestRunCaseStatus::Error,
            failure_kind: Some(FailureKind::Timeout),
            assertions: Vec::new(),
            message: Some(i18n::translate_at(locale, "assertions.call_timeout", &[])),
        };
    }
    if matches!(actual, ActualOutcome::TransportError) {
        return Evaluation {
            status: TestRunCaseStatus::Error,
            failure_kind: Some(FailureKind::TransportError),
            assertions: Vec::new(),
            message: Some(i18n::translate_at(
                locale,
                "assertions.transport_closed",
                &[],
            )),
        };
    }
    if matches!(actual, ActualOutcome::Canceled) {
        return Evaluation {
            status: TestRunCaseStatus::Canceled,
            failure_kind: None,
            assertions: Vec::new(),
            message: Some(i18n::translate_at(locale, "assertions.canceled", &[])),
        };
    }
    if matches!(actual, ActualOutcome::InputRequired) {
        return Evaluation {
            status: TestRunCaseStatus::Error,
            failure_kind: Some(FailureKind::InputRequired),
            assertions: Vec::new(),
            message: Some(i18n::translate_at(
                locale,
                "assertions.input_unsupported",
                &[],
            )),
        };
    }

    let mut expectation_failure = expectation_failure(expect, &actual, record, locale);
    let mut results = Vec::new();
    let mut has_error_failure = false;
    let mut has_warning = false;

    // 负向用例实际成功时，mcp_shape/output_schema 跳过，由 expect 决定 warning/failed。
    let skip_shape =
        expect.outcome == TestOutcome::Rejected && matches!(actual, ActualOutcome::Success);

    for assertion in assertions.iter().filter(|item| item.enabled) {
        let result = evaluate_assertion(
            assertion,
            record,
            &actual,
            output_schema,
            skip_shape,
            locale,
        );
        if !result.passed {
            match result.severity {
                AssertionSeverity::Error => has_error_failure = true,
                AssertionSeverity::Warning => has_warning = true,
            }
        }
        results.push(result);
    }

    if expectation_failure.is_none() {
        if has_error_failure {
            expectation_failure = Some((
                TestRunCaseStatus::Failed,
                FailureKind::AssertionFailed,
                i18n::translate_at(locale, "assertions.assertion_failed", &[]),
            ));
        } else if has_warning {
            expectation_failure = Some((
                TestRunCaseStatus::Warning,
                FailureKind::AssertionFailed,
                i18n::translate_at(locale, "assertions.warning_assertion_failed", &[]),
            ));
        } else if expect.outcome == TestOutcome::Any && !assertions.iter().any(|item| item.enabled)
        {
            expectation_failure = Some((
                TestRunCaseStatus::Warning,
                FailureKind::AssertionFailed,
                i18n::translate_at(locale, "assertions.no_assertions", &[]),
            ));
        }
    }

    match expectation_failure {
        Some((status, kind, message)) => Evaluation {
            status,
            failure_kind: Some(kind),
            assertions: results,
            message: Some(message),
        },
        None => Evaluation {
            status: TestRunCaseStatus::Passed,
            failure_kind: None,
            assertions: results,
            message: None,
        },
    }
}

fn expectation_failure(
    expect: &TestExpect,
    actual: &ActualOutcome,
    record: &CallRecord,
    locale: Locale,
) -> Option<(TestRunCaseStatus, FailureKind, String)> {
    match expect.outcome {
        TestOutcome::Any => None,
        TestOutcome::Success => match actual {
            ActualOutcome::Success => None,
            ActualOutcome::ToolError => Some((
                TestRunCaseStatus::Failed,
                FailureKind::ToolErrorUnexpected,
                i18n::translate_at(locale, "assertions.expected_success_tool_error", &[]),
            )),
            ActualOutcome::RpcError => Some((
                TestRunCaseStatus::Failed,
                FailureKind::ProtocolError,
                i18n::translate_at(locale, "assertions.expected_success_rpc", &[]),
            )),
            _ => Some((
                TestRunCaseStatus::Error,
                FailureKind::Unknown,
                i18n::translate_at(locale, "assertions.unexpected_state", &[]),
            )),
        },
        TestOutcome::ToolError => match actual {
            ActualOutcome::ToolError => None,
            ActualOutcome::Success => Some((
                TestRunCaseStatus::Failed,
                FailureKind::AssertionFailed,
                i18n::translate_at(locale, "assertions.expected_tool_error_success", &[]),
            )),
            ActualOutcome::RpcError => Some((
                TestRunCaseStatus::Failed,
                FailureKind::ProtocolError,
                i18n::translate_at(locale, "assertions.expected_tool_error_rpc", &[]),
            )),
            _ => Some((
                TestRunCaseStatus::Error,
                FailureKind::Unknown,
                i18n::translate_at(locale, "assertions.unexpected_state", &[]),
            )),
        },
        TestOutcome::RpcError => match actual {
            ActualOutcome::RpcError => {
                if matches_rpc(expect, record) {
                    None
                } else {
                    Some((
                        TestRunCaseStatus::Failed,
                        FailureKind::AssertionFailed,
                        i18n::translate_at(locale, "assertions.rpc_mismatch", &[]),
                    ))
                }
            }
            ActualOutcome::ToolError => Some((
                TestRunCaseStatus::Failed,
                FailureKind::ToolErrorUnexpected,
                i18n::translate_at(locale, "assertions.expected_rpc_tool_error", &[]),
            )),
            ActualOutcome::Success => Some((
                TestRunCaseStatus::Failed,
                FailureKind::AssertionFailed,
                i18n::translate_at(locale, "assertions.expected_rpc_success", &[]),
            )),
            _ => Some((
                TestRunCaseStatus::Error,
                FailureKind::Unknown,
                i18n::translate_at(locale, "assertions.unexpected_state", &[]),
            )),
        },
        TestOutcome::Rejected => match actual {
            ActualOutcome::ToolError | ActualOutcome::RpcError => None,
            ActualOutcome::Success => {
                if expect.accept_as_warning {
                    Some((
                        TestRunCaseStatus::Warning,
                        FailureKind::InvalidInputAccepted,
                        i18n::translate_at(locale, "assertions.rejected_warning", &[]),
                    ))
                } else {
                    Some((
                        TestRunCaseStatus::Failed,
                        FailureKind::InvalidInputAccepted,
                        i18n::translate_at(locale, "assertions.rejected_failed", &[]),
                    ))
                }
            }
            _ => Some((
                TestRunCaseStatus::Error,
                FailureKind::Unknown,
                i18n::translate_at(locale, "assertions.unexpected_state", &[]),
            )),
        },
    }
}

fn matches_rpc(expect: &TestExpect, record: &CallRecord) -> bool {
    let Some(CallError::RpcError { code, message, .. }) = &record.error else {
        return false;
    };
    if *code == 0 {
        // code=0 是工具错误的合成码，不能当作协议错误码匹配。
        return false;
    }
    if let Some(expected) = expect.rpc_code
        && *code != expected
    {
        return false;
    }
    if let Some(pattern) = &expect.message_regex {
        match Regex::new(pattern) {
            Ok(regex) if regex.is_match(message) => {}
            Ok(_) => return false,
            Err(_) => return false,
        }
    }
    true
}

fn classify(record: &CallRecord) -> ActualOutcome {
    if record.status == CallStatus::Canceled {
        return ActualOutcome::Canceled;
    }
    match &record.error {
        Some(CallError::Timeout { .. }) => ActualOutcome::Timeout,
        Some(CallError::TransportClosed { .. }) => ActualOutcome::TransportError,
        Some(CallError::HttpStatus { .. } | CallError::ProtocolError { .. }) => {
            ActualOutcome::RpcError
        }
        Some(
            CallError::InputRequired
            | CallError::InputTimeout { .. }
            | CallError::InputUnsupported { .. }
            | CallError::InputInvalid { .. }
            | CallError::InputRoundsExceeded,
        ) => ActualOutcome::InputRequired,
        Some(CallError::TaskUnsupported { .. }) => ActualOutcome::RpcError,
        Some(CallError::RpcError { code, .. }) => {
            if *code == 0 && result_is_error(record.result.as_ref()) {
                ActualOutcome::ToolError
            } else {
                ActualOutcome::RpcError
            }
        }
        Some(_) => ActualOutcome::RpcError,
        None => {
            if result_is_error(record.result.as_ref()) {
                ActualOutcome::ToolError
            } else {
                ActualOutcome::Success
            }
        }
    }
}

pub(crate) fn result_is_error(result: Option<&Value>) -> bool {
    result
        .and_then(Value::as_object)
        .map(|object| {
            object
                .get("isError")
                .or_else(|| object.get("is_error"))
                .and_then(Value::as_bool)
                .unwrap_or(false)
        })
        .unwrap_or(false)
}

fn evaluate_assertion(
    assertion: &TestAssertion,
    record: &CallRecord,
    actual: &ActualOutcome,
    output_schema: Option<&Value>,
    skip_shape: bool,
    locale: Locale,
) -> AssertionResult {
    let mut result = AssertionResult {
        assertion_id: assertion.id.clone(),
        kind: assertion.kind.clone(),
        severity: assertion.severity.clone(),
        passed: true,
        expected: assertion.expected.clone(),
        actual: None,
        message: assertion.message.clone(),
    };

    match assertion.kind {
        AssertionKind::McpShape => {
            if skip_shape {
                result.message = Some(i18n::translate_at(locale, "assertions.skip_shape", &[]));
                return result;
            }
            match mcp_shape(record, actual, locale) {
                Ok(actual_value) => {
                    result.actual = actual_value;
                }
                Err(message) => {
                    result.passed = false;
                    result.message = Some(message);
                }
            }
        }
        AssertionKind::OutputSchema => {
            if matches!(actual, ActualOutcome::ToolError | ActualOutcome::RpcError) {
                result.message = Some(i18n::translate_at(locale, "assertions.skip_schema", &[]));
                return result;
            }
            let Some(structured) = structured_content(record.result.as_ref()) else {
                result.passed = assertion.severity == AssertionSeverity::Warning;
                result.message = Some(i18n::translate_at(locale, "assertions.no_structured", &[]));
                return result;
            };
            let schema = assertion.schema.as_ref().or(output_schema);
            let Some(schema) = schema else {
                result.message = Some(i18n::translate_at(
                    locale,
                    "assertions.no_output_schema",
                    &[],
                ));
                return result;
            };
            let report = schema::validate(schema, structured, locale);
            result.actual = Some(structured.clone());
            if !report.valid {
                result.passed = false;
                result.message = Some(report.errors.join("; "));
            }
        }
        AssertionKind::JsonPath => {
            let root = target_value(record, assertion.target.as_deref());
            let Some(root) = root else {
                result.passed = false;
                result.message = Some(i18n::translate_at(locale, "assertions.no_result", &[]));
                return result;
            };
            match eval_json_path(root, assertion, locale) {
                Ok((actual_value, passed, message)) => {
                    result.actual = Some(actual_value);
                    result.passed = passed;
                    if !passed {
                        result.message = Some(message);
                    }
                }
                Err(message) => {
                    result.passed = false;
                    result.message = Some(message);
                }
            }
        }
        AssertionKind::Content => {
            let text = content_text(record.result.as_ref());
            let passed = match assertion.op.as_deref().unwrap_or("contains") {
                "contains" => text.contains(
                    assertion
                        .expected
                        .as_ref()
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                ),
                "regex" => assertion
                    .expected
                    .as_ref()
                    .and_then(Value::as_str)
                    .and_then(|pattern| Regex::new(pattern).ok())
                    .map(|regex| regex.is_match(&text))
                    .unwrap_or(false),
                _ => false,
            };
            result.actual = Some(Value::String(text));
            if !passed {
                result.passed = false;
                result.message = Some(i18n::translate_at(
                    locale,
                    "assertions.content_mismatch",
                    &[],
                ));
            }
        }
        AssertionKind::Duration => {
            let limit = assertion.value_ms.unwrap_or(u64::MAX);
            result.actual = Some(json!(record.duration_ms));
            if record.duration_ms > limit {
                result.passed = false;
                result.message = Some(i18n::translate_at(
                    locale,
                    "assertions.duration_exceeded",
                    &[
                        ("actual", record.duration_ms.to_string()),
                        ("limit", limit.to_string()),
                    ],
                ));
            }
        }
        AssertionKind::Snapshot => {
            let Some(expected) = &assertion.expected else {
                result.passed = false;
                result.message = Some(i18n::translate_at(
                    locale,
                    "assertions.snapshot_missing_expected",
                    &[],
                ));
                return result;
            };
            let Some(actual_value) = record.result.as_ref() else {
                result.passed = false;
                result.message = Some(i18n::translate_at(locale, "assertions.no_comparable", &[]));
                return result;
            };
            let diffs = diff_values(
                expected,
                actual_value,
                "$",
                &assertion.ignore_paths,
                200,
                locale,
            );
            result.actual = Some(actual_value.clone());
            if !diffs.is_empty() {
                result.passed = false;
                result.message = Some(diffs.join("; "));
            }
        }
    }
    result
}

fn mcp_shape(
    record: &CallRecord,
    actual: &ActualOutcome,
    locale: Locale,
) -> Result<Option<Value>, String> {
    if matches!(actual, ActualOutcome::RpcError) {
        let Some(CallError::RpcError { code, message, .. }) = &record.error else {
            return Err(i18n::translate_at(
                locale,
                "assertions.missing_envelope",
                &[],
            ));
        };
        if *code == 0 {
            return Err(i18n::translate_at(
                locale,
                "assertions.tool_error_as_protocol",
                &[],
            ));
        }
        return Ok(Some(
            json!({ "rpc_error": { "code": code, "message": message } }),
        ));
    }
    let Some(result) = record.result.as_ref() else {
        return Err(i18n::translate_at(locale, "assertions.empty_result", &[]));
    };
    let Some(object) = result.as_object() else {
        return Err(i18n::translate_at(
            locale,
            "assertions.result_not_object",
            &[],
        ));
    };
    match record.method {
        CallMethod::ToolsCall => {
            if let Some(is_error) = object.get("isError").or_else(|| object.get("is_error"))
                && !is_error.is_boolean()
            {
                return Err(i18n::translate_at(
                    locale,
                    "assertions.is_error_not_bool",
                    &[],
                ));
            }
            let Some(content) = object.get("content") else {
                if matches!(actual, ActualOutcome::ToolError) {
                    return Ok(Some(json!({"tool_error": true})));
                }
                return Err(i18n::translate_at(
                    locale,
                    "assertions.missing_content",
                    &[],
                ));
            };
            let Some(items) = content.as_array() else {
                return Err(i18n::translate_at(
                    locale,
                    "assertions.content_not_array",
                    &[],
                ));
            };
            for item in items {
                let Some(item) = item.as_object() else {
                    return Err(i18n::translate_at(
                        locale,
                        "assertions.content_item_not_object",
                        &[],
                    ));
                };
                let kind = item.get("type").and_then(Value::as_str).unwrap_or_default();
                if !matches!(
                    kind,
                    "text" | "image" | "audio" | "resource" | "resource_link"
                ) {
                    return Err(i18n::translate_at(
                        locale,
                        "assertions.unknown_content_type",
                        &[("kind", kind.to_string())],
                    ));
                }
            }
            Ok(Some(json!({ "content_blocks": items.len() })))
        }
        CallMethod::ResourcesRead => {
            let Some(contents) = object.get("contents").and_then(Value::as_array) else {
                return Err(i18n::translate_at(
                    locale,
                    "assertions.missing_contents",
                    &[],
                ));
            };
            for item in contents {
                let Some(item) = item.as_object() else {
                    return Err(i18n::translate_at(
                        locale,
                        "assertions.contents_item_not_object",
                        &[],
                    ));
                };
                if !item.get("uri").map(Value::is_string).unwrap_or(false) {
                    return Err(i18n::translate_at(
                        locale,
                        "assertions.contents_missing_uri",
                        &[],
                    ));
                }
            }
            Ok(Some(json!({ "resource_contents": contents.len() })))
        }
        CallMethod::PromptsGet => {
            let Some(messages) = object.get("messages").and_then(Value::as_array) else {
                return Err(i18n::translate_at(
                    locale,
                    "assertions.missing_messages",
                    &[],
                ));
            };
            for item in messages {
                let Some(item) = item.as_object() else {
                    return Err(i18n::translate_at(
                        locale,
                        "assertions.messages_item_not_object",
                        &[],
                    ));
                };
                if !item.get("role").map(Value::is_string).unwrap_or(false) {
                    return Err(i18n::translate_at(
                        locale,
                        "assertions.messages_missing_role",
                        &[],
                    ));
                }
            }
            Ok(Some(json!({ "prompt_messages": messages.len() })))
        }
        CallMethod::Probe => Ok(None),
    }
}

fn structured_content(result: Option<&Value>) -> Option<&Value> {
    result.and_then(Value::as_object).and_then(|object| {
        object
            .get("structuredContent")
            .or_else(|| object.get("structured_content"))
    })
}

fn target_value<'a>(record: &'a CallRecord, target: Option<&str>) -> Option<&'a Value> {
    match target.unwrap_or("result") {
        "structured_content" => structured_content(record.result.as_ref()),
        "content_text" => None,
        _ => record.result.as_ref(),
    }
}

fn content_text(result: Option<&Value>) -> String {
    let Some(result) = result else {
        return String::new();
    };
    let mut parts = Vec::new();
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        for item in content {
            if let Some(text) = item.get("text").and_then(Value::as_str) {
                parts.push(text.to_string());
            }
        }
    }
    if let Some(contents) = result.get("contents").and_then(Value::as_array) {
        for item in contents {
            if let Some(text) = item.get("text").and_then(Value::as_str) {
                parts.push(text.to_string());
            }
        }
    }
    if let Some(messages) = result.get("messages").and_then(Value::as_array) {
        for item in messages {
            if let Some(text) = item
                .get("content")
                .and_then(|content| content.get("text"))
                .and_then(Value::as_str)
            {
                parts.push(text.to_string());
            }
        }
    }
    parts.join("\n")
}

fn eval_json_path(
    root: &Value,
    assertion: &TestAssertion,
    locale: Locale,
) -> Result<(Value, bool, String), String> {
    let path = assertion.path.as_deref().unwrap_or("$");
    let tokens = parse_path(path, locale)?;
    let actual = extract(root, &tokens)?;
    let op = assertion.op.as_deref().unwrap_or("exists");
    let expected = assertion.expected.as_ref();
    let passed = match op {
        "exists" => actual.is_some(),
        "eq" => expected
            .map(|expected| actual.as_ref() == Some(expected))
            .unwrap_or(false),
        "neq" => expected
            .map(|expected| actual.as_ref() != Some(expected))
            .unwrap_or(false),
        "contains" => match (actual.as_ref(), expected) {
            (Some(Value::String(text)), Some(Value::String(needle))) => text.contains(needle),
            (Some(Value::Array(items)), Some(expected)) => items.contains(expected),
            _ => false,
        },
        "regex" => match (actual.as_ref(), expected.and_then(Value::as_str)) {
            (Some(Value::String(text)), Some(pattern)) => Regex::new(pattern)
                .map(|regex| regex.is_match(text))
                .unwrap_or(false),
            _ => false,
        },
        "type" => match (actual.as_ref(), expected.and_then(Value::as_str)) {
            (Some(value), Some(kind)) => type_name(value) == kind,
            _ => false,
        },
        "length" => {
            let length = match actual.as_ref() {
                Some(Value::Array(items)) => Some(items.len() as u64),
                Some(Value::String(text)) => Some(text.chars().count() as u64),
                Some(Value::Object(map)) => Some(map.len() as u64),
                _ => None,
            };
            expected
                .and_then(Value::as_u64)
                .map(|expected| length == Some(expected))
                .unwrap_or(false)
        }
        "gt" | "gte" | "lt" | "lte" => {
            let left = actual.as_ref().and_then(Value::as_f64);
            let right = expected.and_then(Value::as_f64);
            match (left, right) {
                (Some(left), Some(right)) => match op {
                    "gt" => left > right,
                    "gte" => left >= right,
                    "lt" => left < right,
                    _ => left <= right,
                },
                _ => false,
            }
        }
        "in" => match expected {
            Some(Value::Array(items)) => actual
                .as_ref()
                .map(|value| items.contains(value))
                .unwrap_or(false),
            _ => false,
        },
        _ => false,
    };
    Ok((
        actual.unwrap_or(Value::Null),
        passed,
        i18n::translate_at(
            locale,
            "assertions.json_path_failed",
            &[("path", path.to_string()), ("op", op.to_string())],
        ),
    ))
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PathToken {
    Key(String),
    Index(i64),
    Wildcard,
}

fn parse_path(path: &str, locale: Locale) -> Result<Vec<PathToken>, String> {
    let mut tokens = Vec::new();
    let mut chars = path.chars().peekable();
    if chars.next() != Some('$') {
        return Err(i18n::translate_at(
            locale,
            "assertions.path_must_start",
            &[],
        ));
    }
    while let Some(ch) = chars.next() {
        match ch {
            '.' => {
                let mut key = String::new();
                while let Some(next) = chars.peek() {
                    if *next == '.' || *next == '[' {
                        break;
                    }
                    key.push(chars.next().unwrap());
                }
                if key.is_empty() {
                    return Err(i18n::translate_at(locale, "assertions.path_empty_key", &[]));
                }
                tokens.push(PathToken::Key(key));
            }
            '[' => {
                let mut content = String::new();
                for next in chars.by_ref() {
                    if next == ']' {
                        break;
                    }
                    content.push(next);
                }
                if content == "*" {
                    tokens.push(PathToken::Wildcard);
                } else if let Ok(index) = content.parse::<i64>() {
                    tokens.push(PathToken::Index(index));
                } else {
                    tokens.push(PathToken::Key(
                        content
                            .trim_matches(|ch| ch == '\'' || ch == '"')
                            .to_string(),
                    ));
                }
            }
            _ => {
                return Err(i18n::translate_at(
                    locale,
                    "assertions.path_invalid_char",
                    &[("ch", ch.to_string())],
                ));
            }
        }
    }
    Ok(tokens)
}

fn extract(value: &Value, tokens: &[PathToken]) -> Result<Option<Value>, String> {
    let mut current = value.clone();
    for token in tokens {
        match token {
            PathToken::Key(key) => {
                let Some(next) = current.get(key) else {
                    return Ok(None);
                };
                current = next.clone();
            }
            PathToken::Index(index) => {
                let Some(array) = current.as_array() else {
                    return Ok(None);
                };
                let resolved = if *index < 0 {
                    array.len() as i64 + index
                } else {
                    *index
                };
                let Some(next) = array.get(resolved.max(0) as usize) else {
                    return Ok(None);
                };
                current = next.clone();
            }
            PathToken::Wildcard => {
                let Some(array) = current.as_array() else {
                    return Ok(None);
                };
                current = Value::Array(array.clone());
            }
        }
    }
    Ok(Some(current))
}

fn type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(number) => {
            if number.as_f64().map(|v| v.fract() == 0.0).unwrap_or(false) {
                "integer"
            } else {
                "number"
            }
        }
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn diff_values(
    expected: &Value,
    actual: &Value,
    path: &str,
    ignore_paths: &[String],
    limit: usize,
    locale: Locale,
) -> Vec<String> {
    let mut diffs = Vec::new();
    diff_at(
        expected,
        actual,
        path,
        ignore_paths,
        limit,
        &mut diffs,
        locale,
    );
    diffs
}

fn diff_at(
    expected: &Value,
    actual: &Value,
    path: &str,
    ignore_paths: &[String],
    limit: usize,
    diffs: &mut Vec<String>,
    locale: Locale,
) {
    if diffs.len() >= limit || is_ignored(path, ignore_paths) {
        return;
    }
    match (expected, actual) {
        (Value::Object(left), Value::Object(right)) => {
            let mut keys: Vec<&String> = left.keys().chain(right.keys()).collect();
            keys.sort();
            keys.dedup();
            for key in keys {
                let next = format!("{path}.{key}");
                match (left.get(key), right.get(key)) {
                    (Some(left), Some(right)) => {
                        diff_at(left, right, &next, ignore_paths, limit, diffs, locale)
                    }
                    (Some(_), None) => diffs.push(i18n::translate_at(
                        locale,
                        "assertions.diff_missing",
                        &[("path", next.clone())],
                    )),
                    (None, Some(_)) => diffs.push(i18n::translate_at(
                        locale,
                        "assertions.diff_extra",
                        &[("path", next.clone())],
                    )),
                    (None, None) => {}
                }
            }
        }
        (Value::Array(left), Value::Array(right)) => {
            if left.len() != right.len() {
                diffs.push(i18n::translate_at(
                    locale,
                    "assertions.diff_length",
                    &[
                        ("path", path.to_string()),
                        ("actual", left.len().to_string()),
                        ("expected", right.len().to_string()),
                    ],
                ));
            }
            for (index, (left, right)) in left.iter().zip(right.iter()).enumerate() {
                diff_at(
                    left,
                    right,
                    &format!("{path}[{index}]"),
                    ignore_paths,
                    limit,
                    diffs,
                    locale,
                );
            }
        }
        _ if expected != actual => diffs.push(i18n::translate_at(
            locale,
            "assertions.diff_value",
            &[
                ("path", path.to_string()),
                ("expected", compact(expected)),
                ("actual", compact(actual)),
            ],
        )),
        _ => {}
    }
}

fn is_ignored(path: &str, ignore_paths: &[String]) -> bool {
    ignore_paths.iter().any(|ignore| {
        path == ignore
            || path.starts_with(&format!("{ignore}."))
            || path.starts_with(&format!("{ignore}["))
    })
}

fn compact(value: &Value) -> String {
    let text = serde_json::to_string(value).unwrap_or_default();
    if text.chars().count() > 120 {
        format!("{}…", text.chars().take(120).collect::<String>())
    } else {
        text
    }
}

/// 提取结构化内容中的字段（供测试/报告复用）。
#[allow(dead_code)]
pub fn structured_field(result: &Value, key: &str) -> Option<Value> {
    let structured = structured_content(Some(result))?;
    let map: &Map<String, Value> = structured.as_object()?;
    map.get(key).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::models::{CallOrigin, TransportKind};
    use chrono::Utc;
    use uuid::Uuid;

    fn record(
        status: CallStatus,
        error: Option<CallError>,
        result: Option<Value>,
        method: CallMethod,
    ) -> CallRecord {
        CallRecord {
            id: Uuid::new_v4().to_string(),
            server_id: "s1".to_string(),
            server_name: "mock".to_string(),
            method,
            target: "echo".to_string(),
            params: json!({}),
            result,
            error,
            status,
            duration_ms: 12,
            protocol_version: "2026-07-28".to_string(),
            transport: TransportKind::Stdio,
            truncated: false,
            size_bytes: 0,
            origin: CallOrigin::Test,
            frames: None,
            rounds: None,
            created_at: Utc::now(),
        }
    }

    fn assertion(kind: AssertionKind) -> TestAssertion {
        TestAssertion {
            id: "a1".to_string(),
            kind,
            severity: AssertionSeverity::Error,
            enabled: true,
            target: None,
            path: None,
            op: None,
            expected: None,
            value_ms: None,
            message: None,
            ignore_paths: Vec::new(),
            schema: None,
            schema_ref: None,
        }
    }

    fn expect(outcome: TestOutcome) -> TestExpect {
        TestExpect {
            outcome,
            ..Default::default()
        }
    }

    #[test]
    fn input_required_classifies_as_input_failure() {
        let record = record(
            CallStatus::Error,
            Some(CallError::InputRequired),
            None,
            CallMethod::ToolsCall,
        );
        let evaluation = evaluate(
            &expect(TestOutcome::Success),
            &[],
            &record,
            None,
            Locale::ZhCn,
        );
        assert_eq!(evaluation.status, TestRunCaseStatus::Error);
        assert_eq!(evaluation.failure_kind, Some(FailureKind::InputRequired));
    }

    #[test]
    fn success_and_tool_error_matrix() {
        let ok = record(
            CallStatus::Ok,
            None,
            Some(json!({"content": [{"type": "text", "text": "ok"}], "isError": false})),
            CallMethod::ToolsCall,
        );
        let eval = evaluate(&expect(TestOutcome::Success), &[], &ok, None, Locale::ZhCn);
        assert_eq!(eval.status, TestRunCaseStatus::Passed);

        let tool_error = record(
            CallStatus::Error,
            Some(CallError::RpcError {
                code: 0,
                message: "工具返回 isError=true".to_string(),
                data: None,
            }),
            Some(json!({"content": [], "isError": true})),
            CallMethod::ToolsCall,
        );
        assert_eq!(
            evaluate(
                &expect(TestOutcome::ToolError),
                &[],
                &tool_error,
                None,
                Locale::ZhCn
            )
            .status,
            TestRunCaseStatus::Passed
        );
        assert_eq!(
            evaluate(
                &expect(TestOutcome::Success),
                &[],
                &tool_error,
                None,
                Locale::ZhCn
            )
            .status,
            TestRunCaseStatus::Failed
        );
        assert_eq!(
            evaluate(
                &expect(TestOutcome::Rejected),
                &[],
                &tool_error,
                None,
                Locale::ZhCn
            )
            .status,
            TestRunCaseStatus::Passed
        );
    }

    #[test]
    fn rejected_success_is_warning_or_failed() {
        let ok = record(
            CallStatus::Ok,
            None,
            Some(json!({"content": []})),
            CallMethod::ToolsCall,
        );
        let mut expect = expect(TestOutcome::Rejected);
        expect.accept_as_warning = true;
        assert_eq!(
            evaluate(&expect, &[], &ok, None, Locale::ZhCn).status,
            TestRunCaseStatus::Warning
        );
        expect.accept_as_warning = false;
        assert_eq!(
            evaluate(&expect, &[], &ok, None, Locale::ZhCn).status,
            TestRunCaseStatus::Failed
        );
    }

    #[test]
    fn code_zero_never_matches_rpc_code() {
        let tool_error = record(
            CallStatus::Error,
            Some(CallError::RpcError {
                code: 0,
                message: "工具错误".to_string(),
                data: None,
            }),
            Some(json!({"content": [], "isError": true})),
            CallMethod::ToolsCall,
        );
        let mut expect = expect(TestOutcome::RpcError);
        expect.rpc_code = Some(0);
        assert_eq!(
            evaluate(&expect, &[], &tool_error, None, Locale::ZhCn).status,
            TestRunCaseStatus::Failed
        );
    }

    #[test]
    fn json_path_and_snapshot() {
        let record = record(
            CallStatus::Ok,
            None,
            Some(json!({"structuredContent": {"items": [{"id": 1}], "ok": true}})),
            CallMethod::ToolsCall,
        );
        let mut path = assertion(AssertionKind::JsonPath);
        path.path = Some("$.structuredContent.items[0].id".to_string());
        path.op = Some("eq".to_string());
        path.expected = Some(json!(1));
        let eval = evaluate(
            &expect(TestOutcome::Any),
            &[path],
            &record,
            None,
            Locale::ZhCn,
        );
        assert_eq!(eval.status, TestRunCaseStatus::Passed);

        let mut snapshot = assertion(AssertionKind::Snapshot);
        snapshot.expected = Some(json!({"structuredContent": {"items": [{"id": 2}], "ok": true}}));
        let eval = evaluate(
            &expect(TestOutcome::Any),
            &[snapshot],
            &record,
            None,
            Locale::ZhCn,
        );
        assert_eq!(eval.status, TestRunCaseStatus::Failed);
    }

    #[test]
    fn mcp_shape_requires_content() {
        let record = record(
            CallStatus::Ok,
            None,
            Some(json!({"structuredContent": {"ok": true}})),
            CallMethod::ToolsCall,
        );
        let eval = evaluate(
            &expect(TestOutcome::Success),
            &[assertion(AssertionKind::McpShape)],
            &record,
            None,
            Locale::ZhCn,
        );
        assert_eq!(eval.status, TestRunCaseStatus::Failed);
    }
}
