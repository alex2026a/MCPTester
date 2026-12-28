//! 确定性用例生成器（Schema + 历史样例；纯函数）。

use std::collections::HashSet;

use serde_json::{Map, Value, json};

use crate::i18n::{self, Locale};
use crate::mcp::models::{CapabilitySnapshot, PromptInfo, ResourceInfo, ToolInfo};

use super::contract::{canonical_json, capability_hash, encode_snapshot};
use super::history::HistorySample;
use super::models::{
    AssertionKind, AssertionSeverity, GenerationOptions, GenerationPreview, GenerationProfile,
    GenerationScope, GenerationStats, TestAssertion, TestCaseDraft, TestExpect, TestMethod,
    TestOutcome, TestPriority, TestRisk, TestSource,
};
use super::schema;

const RESOURCE_CASE_LIMIT: usize = 20;
const TEMPLATE_CASE_LIMIT: usize = 10;
const PROMPT_CASE_LIMIT: usize = 20;

type TargetFilter = HashSet<(String, String)>;

fn target_filter(options: &GenerationOptions) -> Option<TargetFilter> {
    options.targets.as_ref().map(|targets| {
        targets
            .iter()
            .map(|item| (item.method.as_str().to_string(), item.target.clone()))
            .collect()
    })
}

fn selected_by_target(
    filter: Option<&TargetFilter>,
    legacy_target: Option<&str>,
    method: &TestMethod,
    target: &str,
) -> bool {
    if let Some(filter) = filter {
        return filter.contains(&(method.as_str().to_string(), target.to_string()));
    }
    legacy_target.is_none_or(|legacy| legacy == target)
}

/// 目标过滤是否允许生成固定的“非法资源 URI”用例。
fn resource_target_in_scope(
    snapshot: &CapabilitySnapshot,
    filter: Option<&TargetFilter>,
    legacy_target: Option<&str>,
) -> bool {
    if let Some(filter) = filter {
        let selected = |target: &str| {
            filter.contains(&(
                TestMethod::ResourcesRead.as_str().to_string(),
                target.to_string(),
            ))
        };
        snapshot.resources.iter().any(|item| selected(&item.uri))
            || snapshot
                .resource_templates
                .iter()
                .any(|item| selected(&item.uri_template))
    } else {
        legacy_target.is_none_or(|target| {
            snapshot.resources.iter().any(|item| item.uri == target)
                || snapshot
                    .resource_templates
                    .iter()
                    .any(|item| item.uri_template == target)
        })
    }
}

fn warn_missing_targets(
    snapshot: &CapabilitySnapshot,
    options: &GenerationOptions,
    warnings: &mut Vec<String>,
    locale: Locale,
) {
    let Some(targets) = options.targets.as_deref().filter(|list| !list.is_empty()) else {
        return;
    };
    let available: HashSet<(String, String)> = snapshot
        .tools
        .iter()
        .map(|item| {
            (
                TestMethod::ToolsCall.as_str().to_string(),
                item.name.clone(),
            )
        })
        .chain(snapshot.resources.iter().map(|item| {
            (
                TestMethod::ResourcesRead.as_str().to_string(),
                item.uri.clone(),
            )
        }))
        .chain(snapshot.resource_templates.iter().map(|item| {
            (
                TestMethod::ResourcesRead.as_str().to_string(),
                item.uri_template.clone(),
            )
        }))
        .chain(snapshot.prompts.iter().map(|item| {
            (
                TestMethod::PromptsGet.as_str().to_string(),
                item.name.clone(),
            )
        }))
        .collect();
    let mut requested: Vec<(String, String)> = targets
        .iter()
        .map(|item| (item.method.as_str().to_string(), item.target.clone()))
        .collect();
    requested.sort_unstable();
    requested.dedup();
    for (method, target) in requested {
        if !available.contains(&(method.clone(), target.clone())) {
            warnings.push(i18n::translate_at(
                locale,
                "generator.target_missing",
                &[("method", method), ("target", target)],
            ));
        }
    }
}

/// 生成用例预览。
pub fn generate(
    snapshot: &CapabilitySnapshot,
    samples: &[HistorySample],
    options: &GenerationOptions,
    locale: Locale,
) -> GenerationPreview {
    let mut warnings = Vec::new();
    let mut cases = Vec::new();

    // 显式目标为空数组：语义是“未选择”，不生成任何用例（含固定非法 URI 用例）。
    if matches!(options.targets.as_deref(), Some([])) {
        warnings.push(i18n::translate_at(locale, "generator.no_targets", &[]));
        return GenerationPreview {
            server_id: snapshot.server_id.clone(),
            capability_hash: capability_hash(snapshot),
            capability_snapshot: encode_snapshot(snapshot),
            cases,
            warnings,
            stats: GenerationStats::default(),
        };
    }

    let filter = target_filter(options);
    let legacy_target = options.target.as_deref();
    let mut tools: Vec<&ToolInfo> = snapshot.tools.iter().collect();
    tools.sort_by(|left, right| left.name.cmp(&right.name));

    let include_tools = matches!(
        options.scope,
        GenerationScope::All | GenerationScope::Tools | GenerationScope::Current
    );
    if include_tools {
        for tool in tools {
            if !selected_by_target(
                filter.as_ref(),
                legacy_target,
                &TestMethod::ToolsCall,
                &tool.name,
            ) {
                continue;
            }
            let mut tool_cases = generate_tool(tool, samples, options, &mut warnings, locale);
            if tool_cases.len() > options.max_cases_per_tool as usize {
                warnings.push(i18n::translate_at(
                    locale,
                    "generator.tools_trimmed",
                    &[
                        ("count", tool.name.clone()),
                        ("max", options.max_cases_per_tool.to_string()),
                    ],
                ));
                tool_cases.truncate(options.max_cases_per_tool as usize);
            }
            cases.extend(tool_cases);
        }
    }

    if options.include_resources
        && matches!(
            options.scope,
            GenerationScope::All | GenerationScope::Resources | GenerationScope::Current
        )
    {
        let mut resources: Vec<&ResourceInfo> = snapshot.resources.iter().collect();
        resources.sort_by(|left, right| left.uri.cmp(&right.uri));
        // 先按目标过滤，再应用数量上限，避免已选接口被前 N 项挤掉。
        resources.retain(|resource| {
            selected_by_target(
                filter.as_ref(),
                legacy_target,
                &TestMethod::ResourcesRead,
                &resource.uri,
            )
        });
        if resources.len() > RESOURCE_CASE_LIMIT {
            warnings.push(i18n::translate_at(
                locale,
                "generator.resources_trimmed",
                &[("max", RESOURCE_CASE_LIMIT.to_string())],
            ));
        }
        for resource in resources.into_iter().take(RESOURCE_CASE_LIMIT) {
            cases.push(resource_case(resource, locale));
        }
        // 资源模板保持快照原顺序，不新增排序；同样先过滤再截断。
        let templates: Vec<_> = snapshot
            .resource_templates
            .iter()
            .filter(|template| {
                selected_by_target(
                    filter.as_ref(),
                    legacy_target,
                    &TestMethod::ResourcesRead,
                    &template.uri_template,
                )
            })
            .collect();
        if templates.len() > TEMPLATE_CASE_LIMIT {
            warnings.push(i18n::translate_at(
                locale,
                "generator.templates_trimmed",
                &[("max", TEMPLATE_CASE_LIMIT.to_string())],
            ));
        }
        for template in templates.into_iter().take(TEMPLATE_CASE_LIMIT) {
            match instantiate_template(&template.uri_template) {
                Some(uri) => cases.push(TestCaseDraft {
                    name: i18n::translate_at(
                        locale,
                        "generator.template_read_case",
                        &[("target", template.name.clone())],
                    ),
                    description: template.description.clone().unwrap_or_default(),
                    method: TestMethod::ResourcesRead,
                    target: uri,
                    arguments: json!({}),
                    expect: TestExpect::default(),
                    assertions: vec![shape_assertion(locale), content_assertion(locale)],
                    tags: vec!["positive".to_string(), "resource_template".to_string()],
                    priority: TestPriority::P1,
                    risk: TestRisk::ReadOnly,
                    source: TestSource::Schema,
                    generation_note: Some(i18n::translate_at(
                        locale,
                        "generator.template_instantiated",
                        &[("template", template.uri_template.clone())],
                    )),
                    enabled: true,
                    timeout_secs: None,
                    retry_count: 0,
                }),
                None => warnings.push(i18n::translate_at(
                    locale,
                    "generator.template_unresolved",
                    &[("template", template.uri_template.clone())],
                )),
            }
        }
        // 固定的非法 URI，保证确定性；没有任何资源时不生成；须受目标门控与既有 <20 条件约束。
        if (!snapshot.resources.is_empty() || !snapshot.resource_templates.is_empty())
            && snapshot.resources.len() < RESOURCE_CASE_LIMIT
            && resource_target_in_scope(snapshot, filter.as_ref(), legacy_target)
        {
            cases.push(TestCaseDraft {
                name: i18n::translate_at(locale, "generator.resource_invalid_uri", &[]),
                description: String::new(),
                method: TestMethod::ResourcesRead,
                target: "mcp://invalid/mcptester".to_string(),
                arguments: json!({}),
                expect: TestExpect {
                    outcome: TestOutcome::Rejected,
                    ..Default::default()
                },
                assertions: vec![shape_assertion(locale)],
                tags: vec![
                    "negative:missing_required".to_string(),
                    "resource:invalid_uri".to_string(),
                ],
                priority: TestPriority::P2,
                risk: TestRisk::ReadOnly,
                source: TestSource::Schema,
                generation_note: Some(i18n::translate_at(
                    locale,
                    "generator.resource_invalid_uri_note",
                    &[],
                )),
                enabled: true,
                timeout_secs: None,
                retry_count: 0,
            });
        }
    }

    if options.include_prompts
        && matches!(
            options.scope,
            GenerationScope::All | GenerationScope::Prompts | GenerationScope::Current
        )
    {
        let mut prompts: Vec<&PromptInfo> = snapshot.prompts.iter().collect();
        prompts.sort_by(|left, right| left.name.cmp(&right.name));
        prompts.retain(|prompt| {
            selected_by_target(
                filter.as_ref(),
                legacy_target,
                &TestMethod::PromptsGet,
                &prompt.name,
            )
        });
        if prompts.len() > PROMPT_CASE_LIMIT {
            warnings.push(i18n::translate_at(
                locale,
                "generator.prompts_trimmed",
                &[("max", PROMPT_CASE_LIMIT.to_string())],
            ));
        }
        for prompt in prompts.into_iter().take(PROMPT_CASE_LIMIT) {
            let mut prompt_cases = generate_prompt(prompt, options, locale);
            cases.append(&mut prompt_cases);
        }
    }

    warn_missing_targets(snapshot, options, &mut warnings, locale);

    // 去重（历史优先）
    let mut seen = HashSet::new();
    cases.retain(|case| {
        let key = format!(
            "{}|{}|{}|{}",
            case.method.as_str(),
            case.target,
            canonical_json(&case.arguments),
            outcome_key(&case.expect.outcome)
        );
        seen.insert(key)
    });

    if cases.len() > options.max_total as usize {
        warnings.push(i18n::translate_at(
            locale,
            "generator.cases_trimmed",
            &[("max", options.max_total.to_string())],
        ));
        cases.truncate(options.max_total as usize);
    }

    let stats = stats(&cases);
    GenerationPreview {
        server_id: snapshot.server_id.clone(),
        capability_hash: capability_hash(snapshot),
        capability_snapshot: encode_snapshot(snapshot),
        cases,
        warnings,
        stats,
    }
}

fn generate_tool(
    tool: &ToolInfo,
    samples: &[HistorySample],
    options: &GenerationOptions,
    warnings: &mut Vec<String>,
    locale: Locale,
) -> Vec<TestCaseDraft> {
    let (risk, risk_warnings) = classify_risk(tool, locale);
    warnings.extend(risk_warnings);
    let enabled = risk != TestRisk::Destructive || options.allow_destructive;
    let schema = tool
        .input_schema
        .as_ref()
        .filter(|value| schema::is_usable(value));
    let Some(schema) = schema else {
        return vec![TestCaseDraft {
            name: i18n::translate_at(
                locale,
                "generator.manual_placeholder",
                &[("target", tool.name.clone())],
            ),
            description: tool.description.clone().unwrap_or_default(),
            method: TestMethod::ToolsCall,
            target: tool.name.clone(),
            arguments: json!({}),
            expect: TestExpect::default(),
            assertions: vec![shape_assertion(locale)],
            tags: vec!["positive".to_string(), "needs-review".to_string()],
            priority: TestPriority::P1,
            risk,
            source: TestSource::Schema,
            generation_note: Some(i18n::translate_at(
                locale,
                "generator.manual_placeholder_note",
                &[],
            )),
            enabled,
            timeout_secs: None,
            retry_count: 0,
        }];
    };

    let history = samples
        .iter()
        .find(|sample| sample.method == TestMethod::ToolsCall && sample.target == tool.name);
    let (mut base_args, source, note) = match history {
        Some(sample) if schema::validate(schema, &sample.arguments, locale).valid => (
            sample.arguments.clone(),
            TestSource::History,
            i18n::translate_at(
                locale,
                "generator.history_sample",
                &[("id", sample.record_id.clone())],
            ),
        ),
        Some(_) => {
            warnings.push(i18n::translate_at(
                locale,
                "generator.history_invalid",
                &[("tool", tool.name.clone())],
            ));
            let (value, warns) = schema::generate_positive(schema, options.seed, locale);
            warnings.extend(warns);
            (
                value,
                TestSource::Schema,
                i18n::translate_at(locale, "generator.schema_generated", &[]),
            )
        }
        None => {
            let (value, warns) = schema::generate_positive(schema, options.seed, locale);
            warnings.extend(warns);
            (
                value,
                TestSource::Schema,
                i18n::translate_at(locale, "generator.schema_generated", &[]),
            )
        }
    };
    if !base_args.is_object() {
        warnings.push(i18n::translate_at(
            locale,
            "generator.schema_not_object",
            &[("tool", tool.name.clone())],
        ));
        base_args = json!({});
    }

    let mut cases = Vec::new();
    cases.push(tool_case(
        tool,
        i18n::translate_at(
            locale,
            "generator.positive_baseline",
            &[("target", tool.name.clone())],
        ),
        base_args.clone(),
        TestExpect::default(),
        positive_assertions(tool, locale),
        vec!["positive".to_string()],
        TestPriority::P0,
        risk.clone(),
        source,
        note,
        enabled,
    ));

    if options.profile != GenerationProfile::Smoke
        && let Some(Value::Object(properties)) = schema.get("properties")
        && !properties.is_empty()
        && optional_exists(schema, properties)
        && let Some((args, warns)) = schema::generate_with_optional(schema, options.seed, locale)
    {
        warnings.extend(warns);
        if args != base_args {
            cases.push(tool_case(
                tool,
                i18n::translate_at(
                    locale,
                    "generator.all_optional",
                    &[("target", tool.name.clone())],
                ),
                args,
                TestExpect::default(),
                positive_assertions(tool, locale),
                vec!["positive".to_string(), "positive:optional".to_string()],
                TestPriority::P1,
                risk.clone(),
                TestSource::Schema,
                i18n::translate_at(locale, "generator.all_optional_note", &[]),
                enabled,
            ));
        }
    }

    if options.include_boundary && options.profile != GenerationProfile::Smoke {
        cases.extend(boundary_cases(
            tool, schema, &base_args, &risk, enabled, options, warnings, locale,
        ));
    }
    if options.include_negative && options.profile != GenerationProfile::Smoke {
        cases.extend(negative_cases(
            tool, schema, &base_args, &risk, enabled, warnings, locale,
        ));
    }
    cases
}

#[allow(clippy::too_many_arguments)]
fn tool_case(
    tool: &ToolInfo,
    name: String,
    arguments: Value,
    expect: TestExpect,
    assertions: Vec<TestAssertion>,
    tags: Vec<String>,
    priority: TestPriority,
    risk: TestRisk,
    source: TestSource,
    note: String,
    enabled: bool,
) -> TestCaseDraft {
    TestCaseDraft {
        name,
        description: tool.description.clone().unwrap_or_default(),
        method: TestMethod::ToolsCall,
        target: tool.name.clone(),
        arguments,
        expect,
        assertions,
        tags,
        priority,
        risk,
        source,
        generation_note: Some(note),
        enabled,
        timeout_secs: None,
        retry_count: 0,
    }
}

fn positive_assertions(tool: &ToolInfo, locale: Locale) -> Vec<TestAssertion> {
    let mut assertions = vec![shape_assertion(locale)];
    if tool.output_schema.is_some() {
        assertions.push(TestAssertion {
            id: "output_schema".to_string(),
            kind: AssertionKind::OutputSchema,
            severity: AssertionSeverity::Error,
            enabled: true,
            target: Some("structured_content".to_string()),
            path: None,
            op: None,
            expected: None,
            value_ms: None,
            message: Some(i18n::translate_at(
                locale,
                "generator.output_schema_assertion",
                &[],
            )),
            ignore_paths: Vec::new(),
            schema: None,
            schema_ref: Some("output_schema".to_string()),
        });
    }
    assertions
}

fn shape_assertion(locale: Locale) -> TestAssertion {
    TestAssertion {
        id: "mcp_shape".to_string(),
        kind: AssertionKind::McpShape,
        severity: AssertionSeverity::Error,
        enabled: true,
        target: None,
        path: None,
        op: None,
        expected: None,
        value_ms: None,
        message: Some(i18n::translate_at(locale, "generator.shape_assertion", &[])),
        ignore_paths: Vec::new(),
        schema: None,
        schema_ref: None,
    }
}

fn content_assertion(locale: Locale) -> TestAssertion {
    TestAssertion {
        id: "content_non_empty".to_string(),
        kind: AssertionKind::Content,
        severity: AssertionSeverity::Warning,
        enabled: true,
        target: None,
        path: None,
        op: Some("regex".to_string()),
        expected: Some(Value::String(".+".to_string())),
        value_ms: None,
        message: Some(i18n::translate_at(
            locale,
            "generator.content_assertion",
            &[],
        )),
        ignore_paths: Vec::new(),
        schema: None,
        schema_ref: None,
    }
}

fn optional_exists(schema: &Value, properties: &Map<String, Value>) -> bool {
    let required: HashSet<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    properties
        .keys()
        .any(|key| !required.contains(key.as_str()))
}

#[allow(clippy::too_many_arguments)]
fn boundary_cases(
    tool: &ToolInfo,
    schema: &Value,
    base: &Value,
    risk: &TestRisk,
    enabled: bool,
    options: &GenerationOptions,
    warnings: &mut Vec<String>,
    locale: Locale,
) -> Vec<TestCaseDraft> {
    let mut cases = Vec::new();
    for (path, field_schema) in collect_fields(schema) {
        let Some(object) = field_schema.as_object() else {
            continue;
        };
        if let Some(min) = object.get("minimum").and_then(Value::as_f64) {
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                json!(min),
                "min",
                "boundary:min",
                true,
                risk,
                enabled,
                locale,
            );
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                json!(min - 1.0),
                "min-1",
                "boundary:invalid",
                false,
                risk,
                enabled,
                locale,
            );
        }
        if let Some(max) = object.get("maximum").and_then(Value::as_f64) {
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                json!(max),
                "max",
                "boundary:max",
                true,
                risk,
                enabled,
                locale,
            );
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                json!(max + 1.0),
                "max+1",
                "boundary:invalid",
                false,
                risk,
                enabled,
                locale,
            );
        }
        if let Some(min) = object.get("minLength").and_then(Value::as_u64) {
            let text = "a".repeat(min.min(4096) as usize);
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                Value::String(text),
                "minLength",
                "boundary:min",
                true,
                risk,
                enabled,
                locale,
            );
            if min > 0 {
                let text = "a".repeat((min - 1).min(4096) as usize);
                push_boundary(
                    &mut cases,
                    tool,
                    base,
                    &path,
                    Value::String(text),
                    "minLength-1",
                    "boundary:invalid",
                    false,
                    risk,
                    enabled,
                    locale,
                );
            }
        }
        if let Some(max) = object.get("maxLength").and_then(Value::as_u64) {
            let text = "a".repeat(max.min(4096) as usize);
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                Value::String(text),
                "maxLength",
                "boundary:max",
                true,
                risk,
                enabled,
                locale,
            );
            if max < 4096 {
                let text = "a".repeat((max + 1).min(4096) as usize);
                push_boundary(
                    &mut cases,
                    tool,
                    base,
                    &path,
                    Value::String(text),
                    "maxLength+1",
                    "boundary:invalid",
                    false,
                    risk,
                    enabled,
                    locale,
                );
            }
        }
        if let Some(Value::Array(values)) = object.get("enum") {
            for (index, value) in values.iter().take(5).enumerate() {
                push_boundary(
                    &mut cases,
                    tool,
                    base,
                    &path,
                    value.clone(),
                    &format!("enum{index}"),
                    "boundary:enum",
                    true,
                    risk,
                    enabled,
                    locale,
                );
            }
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                Value::String("__invalid_enum__".to_string()),
                "enum-invalid",
                "boundary:invalid",
                false,
                risk,
                enabled,
                locale,
            );
        }
        if let Some(min) = object.get("minItems").and_then(Value::as_u64)
            && min <= 20
        {
            let items = vec![Value::Null; min as usize];
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                Value::Array(items),
                "minItems",
                "boundary:min",
                true,
                risk,
                enabled,
                locale,
            );
        }
        if let Some(max) = object.get("maxItems").and_then(Value::as_u64)
            && max <= 20
        {
            let items = vec![Value::Null; max as usize];
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                Value::Array(items),
                "maxItems",
                "boundary:max",
                true,
                risk,
                enabled,
                locale,
            );
            let items = vec![Value::Null; (max + 1) as usize];
            push_boundary(
                &mut cases,
                tool,
                base,
                &path,
                Value::Array(items),
                "maxItems+1",
                "boundary:invalid",
                false,
                risk,
                enabled,
                locale,
            );
        }
    }
    if cases.len() > options.max_cases_per_tool as usize {
        warnings.push(i18n::translate_at(
            locale,
            "generator.boundary_trimmed",
            &[("tool", tool.name.clone())],
        ));
        cases.truncate(options.max_cases_per_tool as usize);
    }
    cases
}

#[allow(clippy::too_many_arguments)]
fn push_boundary(
    cases: &mut Vec<TestCaseDraft>,
    tool: &ToolInfo,
    base: &Value,
    path: &[String],
    value: Value,
    label: &str,
    tag: &str,
    valid: bool,
    risk: &TestRisk,
    enabled: bool,
    locale: Locale,
) {
    let mut arguments = base.clone();
    if !set_path(&mut arguments, path, value.clone()) {
        return;
    }
    let field = path.join(".");
    cases.push(tool_case(
        tool,
        i18n::translate_at(
            locale,
            "generator.boundary_case",
            &[
                ("target", tool.name.clone()),
                ("field", field.clone()),
                ("value", compact(&value)),
            ],
        ),
        arguments,
        if valid {
            TestExpect::default()
        } else {
            TestExpect {
                outcome: TestOutcome::Rejected,
                ..Default::default()
            }
        },
        vec![shape_assertion(locale)],
        vec![tag.to_string(), "boundary".to_string()],
        if valid {
            TestPriority::P1
        } else {
            TestPriority::P2
        },
        risk.clone(),
        TestSource::Schema,
        i18n::translate_at(
            locale,
            "generator.boundary_note",
            &[("field", field.clone()), ("label", label.to_string())],
        ),
        enabled,
    ));
}

fn negative_cases(
    tool: &ToolInfo,
    schema: &Value,
    base: &Value,
    risk: &TestRisk,
    enabled: bool,
    warnings: &mut Vec<String>,
    locale: Locale,
) -> Vec<TestCaseDraft> {
    let mut cases = Vec::new();
    let required: Vec<String> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    for key in &required {
        let mut args = base.clone();
        if let Some(object) = args.as_object_mut() {
            object.remove(key);
        }
        cases.push(negative_case(
            tool,
            args,
            i18n::translate_at(
                locale,
                "generator.missing_required",
                &[("key", key.clone())],
            ),
            "negative:missing_required",
            risk,
            enabled,
            locale,
        ));
    }
    for (path, field_schema) in collect_fields(schema) {
        let Some(object) = field_schema.as_object() else {
            continue;
        };
        let Some(kind) = object.get("type").and_then(Value::as_str) else {
            continue;
        };
        if !required.contains(&path[0]) && path.len() == 1 {
            continue;
        }
        let mut type_args = base.clone();
        if set_path(&mut type_args, &path, wrong_type(kind)) {
            cases.push(negative_case(
                tool,
                type_args,
                i18n::translate_at(locale, "generator.wrong_type", &[("field", path.join("."))]),
                "negative:type",
                risk,
                enabled,
                locale,
            ));
        }
        if kind != "null" && object.get("nullable").and_then(Value::as_bool) != Some(true) {
            let mut null_args = base.clone();
            if set_path(&mut null_args, &path, Value::Null) {
                cases.push(negative_case(
                    tool,
                    null_args,
                    i18n::translate_at(
                        locale,
                        "generator.null_field",
                        &[("field", path.join("."))],
                    ),
                    "negative:null",
                    risk,
                    enabled,
                    locale,
                ));
            }
        }
    }
    if schema.get("additionalProperties").and_then(Value::as_bool) == Some(false) {
        let mut args = base.clone();
        if let Some(object) = args.as_object_mut() {
            object.insert("__mcptester_extra__".to_string(), Value::Bool(true));
            cases.push(negative_case(
                tool,
                args,
                i18n::translate_at(locale, "generator.extra_field", &[]),
                "negative:additional_property",
                risk,
                enabled,
                locale,
            ));
        }
    }
    cases.sort_by(|left, right| left.name.cmp(&right.name));
    if cases.len() > 12 {
        warnings.push(i18n::translate_at(
            locale,
            "generator.negative_trimmed",
            &[("tool", tool.name.clone())],
        ));
        cases.truncate(12);
    }
    cases
}

fn negative_case(
    tool: &ToolInfo,
    arguments: Value,
    note: String,
    tag: &str,
    risk: &TestRisk,
    enabled: bool,
    locale: Locale,
) -> TestCaseDraft {
    tool_case(
        tool,
        i18n::translate_at(
            locale,
            "generator.negative_case",
            &[("target", tool.name.clone()), ("note", note.clone())],
        ),
        arguments,
        TestExpect {
            outcome: TestOutcome::Rejected,
            ..Default::default()
        },
        vec![shape_assertion(locale)],
        vec![tag.to_string(), "negative".to_string()],
        TestPriority::P1,
        risk.clone(),
        TestSource::Schema,
        note,
        enabled,
    )
}

fn collect_fields(schema: &Value) -> Vec<(Vec<String>, Value)> {
    let mut fields = Vec::new();
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return fields;
    };
    for (key, field_schema) in properties {
        fields.push((vec![key.clone()], field_schema.clone()));
        if let Some(nested) = field_schema.get("properties").and_then(Value::as_object) {
            for (nested_key, nested_schema) in nested {
                fields.push((vec![key.clone(), nested_key.clone()], nested_schema.clone()));
            }
        }
    }
    fields
}

fn set_path(value: &mut Value, path: &[String], replacement: Value) -> bool {
    if path.is_empty() {
        *value = replacement;
        return true;
    }
    let Some(object) = value.as_object_mut() else {
        return false;
    };
    if path.len() == 1 {
        object.insert(path[0].clone(), replacement);
        return true;
    }
    let Some(child) = object.get_mut(&path[0]) else {
        return false;
    };
    set_path(child, &path[1..], replacement)
}

fn wrong_type(kind: &str) -> Value {
    match kind {
        "string" => json!(123),
        "integer" | "number" => json!("not-a-number"),
        "boolean" => json!("not-a-boolean"),
        "array" => json!({}),
        "object" => json!([]),
        _ => Value::Null,
    }
}

fn generate_prompt(
    prompt: &PromptInfo,
    options: &GenerationOptions,
    locale: Locale,
) -> Vec<TestCaseDraft> {
    let required: Map<String, Value> = prompt
        .arguments
        .iter()
        .filter(|arg| arg.required)
        .map(|arg| (arg.name.clone(), Value::String("test".to_string())))
        .collect();
    let mut all = required.clone();
    for arg in &prompt.arguments {
        all.entry(arg.name.clone())
            .or_insert_with(|| Value::String("test".to_string()));
    }
    let mut cases = vec![TestCaseDraft {
        name: i18n::translate_at(
            locale,
            "generator.prompt_baseline",
            &[("target", prompt.name.clone())],
        ),
        description: prompt.description.clone().unwrap_or_default(),
        method: TestMethod::PromptsGet,
        target: prompt.name.clone(),
        arguments: Value::Object(required.clone()),
        expect: TestExpect::default(),
        assertions: vec![shape_assertion(locale), content_assertion(locale)],
        tags: vec!["positive".to_string(), "prompt".to_string()],
        priority: TestPriority::P1,
        risk: TestRisk::ReadOnly,
        source: TestSource::Schema,
        generation_note: Some(i18n::translate_at(
            locale,
            "generator.required_minimal",
            &[],
        )),
        enabled: true,
        timeout_secs: None,
        retry_count: 0,
    }];
    if all != required && options.profile != GenerationProfile::Smoke {
        cases.push(TestCaseDraft {
            name: i18n::translate_at(
                locale,
                "generator.all_args",
                &[("target", prompt.name.clone())],
            ),
            description: prompt.description.clone().unwrap_or_default(),
            method: TestMethod::PromptsGet,
            target: prompt.name.clone(),
            arguments: Value::Object(all),
            expect: TestExpect::default(),
            assertions: vec![shape_assertion(locale), content_assertion(locale)],
            tags: vec!["positive".to_string(), "prompt".to_string()],
            priority: TestPriority::P2,
            risk: TestRisk::ReadOnly,
            source: TestSource::Schema,
            generation_note: Some(i18n::translate_at(locale, "generator.all_args_note", &[])),
            enabled: true,
            timeout_secs: None,
            retry_count: 0,
        });
    }
    if options.include_negative
        && let Some(first) = prompt.arguments.iter().find(|arg| arg.required)
    {
        let mut missing = required.clone();
        missing.remove(&first.name);
        cases.push(TestCaseDraft {
            name: i18n::translate_at(
                locale,
                "generator.prompt_negative",
                &[("target", prompt.name.clone()), ("arg", first.name.clone())],
            ),
            description: prompt.description.clone().unwrap_or_default(),
            method: TestMethod::PromptsGet,
            target: prompt.name.clone(),
            arguments: Value::Object(missing),
            expect: TestExpect {
                outcome: TestOutcome::Rejected,
                ..Default::default()
            },
            assertions: vec![shape_assertion(locale)],
            tags: vec![
                "negative:missing_required".to_string(),
                "prompt".to_string(),
            ],
            priority: TestPriority::P1,
            risk: TestRisk::ReadOnly,
            source: TestSource::Schema,
            generation_note: Some(i18n::translate_at(
                locale,
                "generator.missing_prompt_arg",
                &[("arg", first.name.clone())],
            )),
            enabled: true,
            timeout_secs: None,
            retry_count: 0,
        });
    }
    cases
}

fn resource_case(resource: &ResourceInfo, locale: Locale) -> TestCaseDraft {
    TestCaseDraft {
        name: i18n::translate_at(
            locale,
            "generator.resource_read",
            &[("target", resource.name.clone())],
        ),
        description: resource.description.clone().unwrap_or_default(),
        method: TestMethod::ResourcesRead,
        target: resource.uri.clone(),
        arguments: json!({}),
        expect: TestExpect::default(),
        assertions: vec![shape_assertion(locale), content_assertion(locale)],
        tags: vec!["positive".to_string(), "resource".to_string()],
        priority: TestPriority::P1,
        risk: TestRisk::ReadOnly,
        source: TestSource::Schema,
        generation_note: Some(i18n::translate_at(
            locale,
            "generator.resource_read_note",
            &[("uri", resource.uri.clone())],
        )),
        enabled: true,
        timeout_secs: None,
        retry_count: 0,
    }
}

fn instantiate_template(template: &str) -> Option<String> {
    let mut output = String::new();
    let mut chars = template.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '{' {
            output.push(ch);
            continue;
        }
        let mut expression = String::new();
        let mut closed = false;
        for next in chars.by_ref() {
            if next == '}' {
                closed = true;
                break;
            }
            expression.push(next);
        }
        if !closed {
            return None;
        }
        let name = expression
            .trim_start_matches('+')
            .trim_start_matches('?')
            .trim_start_matches('#')
            .split(',')
            .next()
            .unwrap_or("id")
            .trim();
        if name.is_empty() {
            return None;
        }
        output.push_str(if name.eq_ignore_ascii_case("id") {
            "1"
        } else {
            "test"
        });
    }
    Some(output)
}

pub fn classify_risk(tool: &ToolInfo, locale: Locale) -> (TestRisk, Vec<String>) {
    let mut warnings = Vec::new();
    let annotations = tool.annotations.as_ref().and_then(Value::as_object);
    let has_bool = annotations
        .map(|object| {
            [
                "readOnlyHint",
                "destructiveHint",
                "idempotentHint",
                "openWorldHint",
            ]
            .iter()
            .any(|key| object.get(*key).map(Value::is_boolean).unwrap_or(false))
        })
        .unwrap_or(false);
    let read_only = annotations
        .and_then(|object| object.get("readOnlyHint"))
        .and_then(Value::as_bool);
    let destructive = annotations
        .and_then(|object| object.get("destructiveHint"))
        .and_then(Value::as_bool);
    let hard = contains_word(&tool.name, HARD_DESTRUCTIVE);

    if !has_bool {
        return (
            if hard {
                TestRisk::Destructive
            } else {
                TestRisk::Unknown
            },
            warnings,
        );
    }
    if read_only == Some(true) {
        if hard {
            warnings.push(i18n::translate_at(
                locale,
                "generator.risk_downgraded",
                &[("tool", tool.name.clone())],
            ));
            return (TestRisk::Unknown, warnings);
        }
        if destructive == Some(true) {
            warnings.push(i18n::translate_at(
                locale,
                "generator.risk_conflict",
                &[("tool", tool.name.clone())],
            ));
        }
        return (TestRisk::ReadOnly, warnings);
    }
    if destructive == Some(true) || (destructive.is_none() && read_only != Some(true)) {
        return (TestRisk::Destructive, warnings);
    }
    if hard {
        return (TestRisk::Destructive, warnings);
    }
    if destructive == Some(false) {
        return (TestRisk::Write, warnings);
    }
    (TestRisk::Unknown, warnings)
}

const HARD_DESTRUCTIVE: &[&str] = &[
    "delete",
    "remove",
    "drop",
    "truncate",
    "wipe",
    "purge",
    "erase",
    "destroy",
    "unlink",
    "revoke",
    "terminate",
    "shutdown",
    "kill",
    "pay",
    "charge",
    "refund",
    "transfer",
    "withdraw",
];
fn contains_word(name: &str, words: &[&str]) -> bool {
    let separated = camel_to_words(name);
    separated
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .any(|word| words.contains(&word.to_ascii_lowercase().as_str()))
}

fn camel_to_words(name: &str) -> String {
    let mut output = String::new();
    let mut previous_lower = false;
    for ch in name.chars() {
        if ch.is_uppercase() && previous_lower {
            output.push('_');
        }
        output.push(ch);
        previous_lower = ch.is_lowercase() || ch.is_ascii_digit();
    }
    output
}

fn outcome_key(outcome: &TestOutcome) -> &'static str {
    match outcome {
        TestOutcome::Success => "success",
        TestOutcome::ToolError => "tool_error",
        TestOutcome::RpcError => "rpc_error",
        TestOutcome::Rejected => "rejected",
        TestOutcome::Any => "any",
    }
}

fn stats(cases: &[TestCaseDraft]) -> GenerationStats {
    let mut stats = GenerationStats {
        total: cases.len() as u32,
        ..Default::default()
    };
    for case in cases {
        if case.tags.iter().any(|tag| tag == "positive") {
            stats.positive += 1;
        }
        if case.tags.iter().any(|tag| tag.starts_with("boundary")) {
            stats.boundary += 1;
        }
        if case.tags.iter().any(|tag| tag.starts_with("negative")) {
            stats.negative += 1;
        }
        if case
            .tags
            .iter()
            .any(|tag| tag == "resource" || tag == "resource_template")
        {
            stats.resources += 1;
        }
        if case.tags.iter().any(|tag| tag == "prompt") {
            stats.prompts += 1;
        }
        match case.risk {
            TestRisk::ReadOnly => stats.read_only += 1,
            TestRisk::Write => stats.write += 1,
            TestRisk::Unknown => stats.unknown += 1,
            TestRisk::Destructive => stats.destructive += 1,
        }
    }
    stats
}

fn compact(value: &Value) -> String {
    let text = serde_json::to_string(value).unwrap_or_default();
    if text.chars().count() > 48 {
        format!("{}…", text.chars().take(48).collect::<String>())
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::models::{
        CapabilitySnapshot, PromptArgument, PromptInfo, ResourceInfo, ResourceTemplateInfo,
        ToolInfo,
    };
    use crate::testing::contract::parse_snapshot;
    use crate::testing::models::GenerationTarget;
    use chrono::Utc;
    use serde_json::json;

    fn snapshot(tool: ToolInfo) -> CapabilitySnapshot {
        CapabilitySnapshot {
            server_id: "s1".to_string(),
            tools: vec![tool],
            resources: Vec::new(),
            resource_templates: Vec::new(),
            prompts: Vec::new(),
            fetched_at: Utc::now(),
            stale: false,
            warnings: Vec::new(),
        }
    }

    fn tool(schema: Value) -> ToolInfo {
        ToolInfo {
            name: "bounded".to_string(),
            title: None,
            description: Some("边界测试".to_string()),
            input_schema: Some(schema),
            output_schema: None,
            annotations: Some(json!({"readOnlyHint": true})),
        }
    }

    #[test]
    fn generates_positive_boundary_and_negative_deterministically() {
        let tool = tool(json!({
            "type": "object",
            "required": ["name", "count"],
            "properties": {
                "name": {"type": "string", "minLength": 2},
                "count": {"type": "integer", "minimum": 1, "maximum": 5},
                "tag": {"enum": ["a", "b"]}
            },
            "additionalProperties": false
        }));
        let options = GenerationOptions::default();
        let first = generate(&snapshot(tool.clone()), &[], &options, Locale::ZhCn);
        let second = generate(&snapshot(tool), &[], &options, Locale::ZhCn);
        assert_eq!(first.cases.len(), second.cases.len());
        assert_eq!(
            first
                .cases
                .iter()
                .map(|case| (case.name.clone(), case.arguments.clone()))
                .collect::<Vec<_>>(),
            second
                .cases
                .iter()
                .map(|case| (case.name.clone(), case.arguments.clone()))
                .collect::<Vec<_>>()
        );
        assert!(first.stats.positive >= 1);
        assert!(first.stats.boundary >= 1);
        assert!(first.stats.negative >= 1);
        assert!(
            first
                .cases
                .iter()
                .any(|case| case.expect.outcome == TestOutcome::Rejected)
        );
    }

    #[test]
    fn preview_snapshot_string_is_hash_stable() {
        let preview = generate(
            &snapshot(tool(json!({
                "type": "object",
                "properties": {
                    "ratio": {"type": "number", "default": 1.0}
                }
            }))),
            &[],
            &GenerationOptions::default(),
            Locale::ZhCn,
        );
        let (_, parsed) = parse_snapshot(&preview.capability_snapshot).expect("预览快照应可解析");
        assert_eq!(capability_hash(&parsed), preview.capability_hash);
        assert!(preview.capability_snapshot.contains("\"default\":1.0"));
    }

    #[test]
    fn empty_schema_is_placeholder() {
        let preview = generate(
            &snapshot(tool(json!({}))),
            &[],
            &GenerationOptions::default(),
            Locale::ZhCn,
        );
        assert_eq!(preview.cases.len(), 1);
        assert!(
            preview.cases[0]
                .generation_note
                .as_deref()
                .unwrap()
                .contains("无可用")
        );
    }

    #[test]
    fn destructive_risk_is_disabled_by_default() {
        let mut tool = tool(json!({"type": "object"}));
        tool.name = "delete_file".to_string();
        tool.annotations = Some(json!({"destructiveHint": true}));
        let preview = generate(
            &snapshot(tool),
            &[],
            &GenerationOptions::default(),
            Locale::ZhCn,
        );
        assert_eq!(preview.stats.destructive, 1);
        assert!(!preview.cases[0].enabled);
    }

    #[test]
    fn template_instantiation() {
        assert_eq!(
            instantiate_template("mock://item/{id}").as_deref(),
            Some("mock://item/1")
        );
        assert_eq!(
            instantiate_template("file:///{path}").as_deref(),
            Some("file:///test")
        );
        assert!(instantiate_template("file:///{").is_none());
    }

    fn readonly_tool(name: &str) -> ToolInfo {
        ToolInfo {
            name: name.to_string(),
            title: None,
            description: Some(format!("{name} description")),
            input_schema: Some(json!({
                "type": "object",
                "properties": {"q": {"type": "string"}}
            })),
            output_schema: None,
            annotations: Some(json!({"readOnlyHint": true})),
        }
    }

    fn resource(uri: &str) -> ResourceInfo {
        ResourceInfo {
            uri: uri.to_string(),
            name: format!("name:{uri}"),
            title: None,
            description: None,
            mime_type: None,
            size: None,
            annotations: None,
        }
    }

    fn template(uri_template: &str) -> ResourceTemplateInfo {
        ResourceTemplateInfo {
            uri_template: uri_template.to_string(),
            name: format!("tpl:{uri_template}"),
            title: None,
            description: None,
            mime_type: None,
        }
    }

    fn prompt(name: &str) -> PromptInfo {
        PromptInfo {
            name: name.to_string(),
            title: None,
            description: None,
            arguments: vec![PromptArgument {
                name: "text".to_string(),
                description: None,
                required: true,
            }],
        }
    }

    fn capability_snapshot(
        tools: Vec<ToolInfo>,
        resources: Vec<ResourceInfo>,
        resource_templates: Vec<ResourceTemplateInfo>,
        prompts: Vec<PromptInfo>,
    ) -> CapabilitySnapshot {
        CapabilitySnapshot {
            server_id: "s1".to_string(),
            tools,
            resources,
            resource_templates,
            prompts,
            fetched_at: Utc::now(),
            stale: false,
            warnings: Vec::new(),
        }
    }

    fn targets(items: &[(TestMethod, &str)]) -> Vec<GenerationTarget> {
        items
            .iter()
            .map(|(method, target)| GenerationTarget {
                method: method.clone(),
                target: (*target).to_string(),
            })
            .collect()
    }

    #[test]
    fn targets_select_only_chosen_targets() {
        let snapshot = capability_snapshot(
            vec![readonly_tool("alpha"), readonly_tool("beta")],
            vec![resource("mock://r/1")],
            vec![template("mock://t/{id}")],
            vec![prompt("greet")],
        );
        let mut options = GenerationOptions {
            targets: Some(targets(&[
                (TestMethod::ToolsCall, "beta"),
                (TestMethod::PromptsGet, "greet"),
            ])),
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &options, Locale::ZhCn);
        assert!(!preview.cases.is_empty());
        assert!(preview.cases.iter().all(|case| {
            (case.method == TestMethod::ToolsCall && case.target == "beta")
                || (case.method == TestMethod::PromptsGet && case.target == "greet")
        }));
        assert!(
            !preview
                .cases
                .iter()
                .any(|case| case.target == "mcp://invalid/mcptester"),
            "仅选工具与提示词时不应混入固定非法 URI 用例"
        );
        assert!(!preview.cases.iter().any(|case| case.target == "alpha"));
        assert!(preview.cases.iter().any(|case| case.target == "greet"));

        options.targets = Some(targets(&[(TestMethod::ResourcesRead, "mock://t/{id}")]));
        let resource_preview = generate(&snapshot, &[], &options, Locale::ZhCn);
        let template_case = resource_preview
            .cases
            .iter()
            .find(|case| case.method == TestMethod::ResourcesRead && case.target == "mock://t/1")
            .expect("模板应按 uri_template 选中并实例化");
        assert!(
            template_case
                .tags
                .iter()
                .any(|tag| tag == "resource_template")
        );
        assert!(
            resource_preview
                .cases
                .iter()
                .any(|case| case.target == "mcp://invalid/mcptester"),
            "命中已有资源/模板时保留固定非法 URI 用例"
        );
    }

    #[test]
    fn empty_targets_generates_nothing_with_warning() {
        let snapshot = capability_snapshot(
            vec![readonly_tool("echo")],
            vec![resource("mock://r/1")],
            vec![template("mock://t/{id}")],
            vec![prompt("greet")],
        );
        let options = GenerationOptions {
            targets: Some(Vec::new()),
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &options, Locale::ZhCn);
        assert!(preview.cases.is_empty(), "空目标不应生成任何用例");
        assert_eq!(preview.stats.total, 0);
        assert_eq!(preview.capability_hash.len(), 32);
        assert!(
            preview
                .warnings
                .iter()
                .any(|warning| warning == "未选择任何接口，未生成用例")
        );
        let (_, parsed) = parse_snapshot(&preview.capability_snapshot).expect("空目标仍返回快照");
        assert_eq!(capability_hash(&parsed), preview.capability_hash);
    }

    #[test]
    fn missing_target_warns_and_keeps_others() {
        let snapshot = capability_snapshot(vec![readonly_tool("echo")], vec![], vec![], vec![]);
        let options = GenerationOptions {
            targets: Some(targets(&[
                (TestMethod::ToolsCall, "zeta"),
                (TestMethod::ToolsCall, "echo"),
                (TestMethod::ToolsCall, "alpha"),
                (TestMethod::ToolsCall, "zeta"),
            ])),
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &options, Locale::ZhCn);
        assert!(
            preview
                .cases
                .iter()
                .any(|case| case.method == TestMethod::ToolsCall && case.target == "echo")
        );
        let alpha = preview
            .warnings
            .iter()
            .position(|warning| warning.contains("tools_call alpha"))
            .expect("缺失目标 alpha 应有 warning");
        let zeta = preview
            .warnings
            .iter()
            .position(|warning| warning.contains("tools_call zeta"))
            .expect("缺失目标 zeta 应有 warning");
        assert!(alpha < zeta, "缺失目标 warning 顺序应确定");
        assert_eq!(
            preview
                .warnings
                .iter()
                .filter(|warning| warning.contains("tools_call zeta"))
                .count(),
            1,
            "重复选择同一缺失目标只警告一次"
        );
        assert!(
            preview
                .warnings
                .iter()
                .any(|warning| warning == "所选接口不存在或已下线：tools_call alpha")
        );
    }

    #[test]
    fn targets_take_precedence_over_legacy_target() {
        let snapshot = capability_snapshot(
            vec![readonly_tool("alpha"), readonly_tool("beta")],
            vec![],
            vec![],
            vec![],
        );
        let options = GenerationOptions {
            target: Some("alpha".to_string()),
            targets: Some(targets(&[(TestMethod::ToolsCall, "beta")])),
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &options, Locale::ZhCn);
        assert!(!preview.cases.is_empty());
        assert!(
            preview.cases.iter().all(|case| case.target == "beta"),
            "存在 targets 时应忽略旧 target"
        );
    }

    #[test]
    fn legacy_target_still_works_without_targets() {
        let snapshot = capability_snapshot(
            vec![readonly_tool("alpha"), readonly_tool("beta")],
            vec![resource("mock://r/1")],
            vec![],
            vec![],
        );
        let tool_options = GenerationOptions {
            target: Some("alpha".to_string()),
            scope: GenerationScope::Current,
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &tool_options, Locale::ZhCn);
        assert!(!preview.cases.is_empty());
        assert!(preview.cases.iter().all(|case| case.target == "alpha"));
        assert!(
            !preview
                .cases
                .iter()
                .any(|case| case.target == "mcp://invalid/mcptester"),
            "旧 target 为工具时不应混入资源非法 URI 用例"
        );

        let resource_options = GenerationOptions {
            target: Some("mock://r/1".to_string()),
            scope: GenerationScope::Current,
            ..Default::default()
        };
        let resource_preview = generate(&snapshot, &[], &resource_options, Locale::ZhCn);
        assert!(
            resource_preview
                .cases
                .iter()
                .any(|case| case.target == "mock://r/1")
        );
        assert!(
            resource_preview
                .cases
                .iter()
                .any(|case| case.target == "mcp://invalid/mcptester")
        );
    }

    #[test]
    fn fixed_invalid_uri_requires_resource_target() {
        let snapshot = capability_snapshot(
            vec![readonly_tool("echo")],
            vec![resource("mock://r/1")],
            vec![],
            vec![],
        );
        let preview = generate(&snapshot, &[], &GenerationOptions::default(), Locale::ZhCn);
        assert!(
            preview
                .cases
                .iter()
                .any(|case| case.target == "mcp://invalid/mcptester"),
            "旧路径无 target 且存在资源时保留固定非法 URI 用例"
        );

        let tool_only = GenerationOptions {
            targets: Some(targets(&[(TestMethod::ToolsCall, "echo")])),
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &tool_only, Locale::ZhCn);
        assert!(
            !preview
                .cases
                .iter()
                .any(|case| case.target == "mcp://invalid/mcptester"),
            "仅选工具时不追加固定非法 URI 用例"
        );

        let twenty_resources = capability_snapshot(
            vec![],
            (0..20)
                .map(|index| resource(&format!("mock://r/{index:02}")))
                .collect(),
            vec![],
            vec![],
        );
        let selected = GenerationOptions {
            targets: Some(targets(&[(TestMethod::ResourcesRead, "mock://r/00")])),
            ..Default::default()
        };
        let preview = generate(&twenty_resources, &[], &selected, Locale::ZhCn);
        assert!(
            !preview
                .cases
                .iter()
                .any(|case| case.target == "mcp://invalid/mcptester"),
            "沿用快照资源数 <20 的既有前置条件"
        );
    }

    fn large_snapshot() -> CapabilitySnapshot {
        capability_snapshot(
            vec![],
            (1..=21)
                .map(|index| resource(&format!("mock://r/{index:02}")))
                .collect(),
            (1..=11)
                .map(|index| template(&format!("tpl://t{index:02}/{{id}}")))
                .collect(),
            (1..=21)
                .map(|index| prompt(&format!("p{index:02}")))
                .collect(),
        )
    }

    #[test]
    fn targets_outside_old_truncation_are_generated() {
        let snapshot = large_snapshot();
        let options = GenerationOptions {
            targets: Some(targets(&[
                (TestMethod::ResourcesRead, "mock://r/21"),
                (TestMethod::ResourcesRead, "tpl://t11/{id}"),
                (TestMethod::PromptsGet, "p21"),
            ])),
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &options, Locale::ZhCn);
        assert!(
            preview
                .cases
                .iter()
                .any(|case| case.target == "mock://r/21"),
            "原截断线外的单个资源应先过滤后生成"
        );
        assert!(
            preview.cases.iter().any(|case| {
                case.method == TestMethod::ResourcesRead
                    && case
                        .generation_note
                        .as_deref()
                        .is_some_and(|note| note.contains("tpl://t11/{id}"))
            }),
            "原截断线外的单个模板应先过滤后生成"
        );
        assert!(
            preview
                .cases
                .iter()
                .any(|case| case.method == TestMethod::PromptsGet && case.target == "p21"),
            "原截断线外的单个提示词应先过滤后生成"
        );
        for warning in &preview.warnings {
            assert!(
                !warning.contains("超过上限"),
                "单目标先过滤后不应出现裁剪 warning：{warning}"
            );
        }
    }

    #[test]
    fn over_limit_targets_are_trimmed_with_warning() {
        let snapshot = large_snapshot();
        let mut selected = targets(&[]);
        for index in 1..=21 {
            selected.push(GenerationTarget {
                method: TestMethod::ResourcesRead,
                target: format!("mock://r/{index:02}"),
            });
            selected.push(GenerationTarget {
                method: TestMethod::PromptsGet,
                target: format!("p{index:02}"),
            });
        }
        for index in 1..=11 {
            selected.push(GenerationTarget {
                method: TestMethod::ResourcesRead,
                target: format!("tpl://t{index:02}/{{id}}"),
            });
        }
        let options = GenerationOptions {
            targets: Some(selected),
            ..Default::default()
        };
        let preview = generate(&snapshot, &[], &options, Locale::ZhCn);
        let resource_cases = preview
            .cases
            .iter()
            .filter(|case| {
                case.method == TestMethod::ResourcesRead && case.target.starts_with("mock://r/")
            })
            .count();
        assert_eq!(resource_cases, RESOURCE_CASE_LIMIT);
        let template_cases = preview
            .cases
            .iter()
            .filter(|case| case.tags.iter().any(|tag| tag == "resource_template"))
            .count();
        assert_eq!(template_cases, TEMPLATE_CASE_LIMIT);
        let prompt_targets: HashSet<&str> = preview
            .cases
            .iter()
            .filter(|case| case.method == TestMethod::PromptsGet)
            .map(|case| case.target.as_str())
            .collect();
        assert_eq!(prompt_targets.len(), PROMPT_CASE_LIMIT);
        assert!(
            preview
                .warnings
                .iter()
                .any(|warning| { warning == "资源数量超过上限 20，已裁剪" })
        );
        assert!(
            preview
                .warnings
                .iter()
                .any(|warning| { warning == "资源模板数量超过上限 10，已裁剪" })
        );
        assert!(
            preview
                .warnings
                .iter()
                .any(|warning| { warning == "提示词数量超过上限 20，已裁剪" })
        );
    }

    #[test]
    fn boundary_tags_reflect_constraints() {
        let mut tool = readonly_tool("bounded");
        tool.input_schema = Some(json!({
            "type": "object",
            "required": ["n"],
            "properties": {
                "n": {"type": "integer", "minimum": 1, "maximum": 5, "enum": [1, 2]}
            }
        }));
        let preview = generate(
            &snapshot(tool),
            &[],
            &GenerationOptions {
                max_cases_per_tool: 50,
                ..Default::default()
            },
            Locale::ZhCn,
        );
        let boundary_tags: HashSet<&str> = preview
            .cases
            .iter()
            .flat_map(|case| case.tags.iter().map(String::as_str))
            .filter(|tag| tag.starts_with("boundary:"))
            .collect();
        for expected in [
            "boundary:min",
            "boundary:max",
            "boundary:enum",
            "boundary:invalid",
        ] {
            assert!(
                boundary_tags.contains(expected),
                "缺少边界标签 {expected}: {boundary_tags:?}"
            );
        }
        assert!(
            !preview
                .warnings
                .iter()
                .any(|warning| warning.contains("边界用例超过上限"))
        );
        let cases = &preview.cases;
        let valid = cases
            .iter()
            .find(|case| case.tags.iter().any(|tag| tag == "boundary:max"))
            .expect("应有最大边界用例");
        assert_eq!(valid.priority, TestPriority::P1);
        let invalid = cases
            .iter()
            .find(|case| case.tags.iter().any(|tag| tag == "boundary:invalid"))
            .expect("应有非法边界用例");
        assert_eq!(invalid.priority, TestPriority::P2);
    }
}
