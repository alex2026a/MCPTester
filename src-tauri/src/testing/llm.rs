//! LLM 提示词导出（v0.2.1 只做提示词/JSON 导入，不调用模型 API）。

use serde_json::json;

use crate::i18n::Locale;
use crate::mcp::models::CapabilitySnapshot;

use super::models::GenerationOptions;

const ZH_TEMPLATE: &str = include_str!("prompts/llm.zh.md");
const EN_TEMPLATE: &str = include_str!("prompts/llm.en.md");

/// 构造 LLM 提示词。只包含接口定义，不含凭据/历史参数。
pub fn build_prompt(
    snapshot: &CapabilitySnapshot,
    options: &GenerationOptions,
    locale: Locale,
) -> String {
    let definitions = json!({
        "tools": snapshot.tools,
        "resources": snapshot.resources,
        "resource_templates": snapshot.resource_templates,
        "prompts": snapshot.prompts,
    });
    let (template, baseline_note) = match locale {
        Locale::ZhCn => (ZH_TEMPLATE, "echo · 正向基线"),
        Locale::EnUs => (EN_TEMPLATE, "echo · positive baseline"),
    };
    let example = serde_json::to_string_pretty(&json!({
        "schema_version": 1,
        "cases": [{
            "name": baseline_note,
            "description": "",
            "method": "tools_call",
            "target": "echo",
            "arguments": {"text": "test"},
            "expect": {"outcome": "success", "accept_as_warning": false},
            "assertions": [{
                "id": "mcp_shape",
                "kind": "mcp_shape",
                "severity": "error",
                "enabled": true,
                "ignore_paths": []
            }],
            "tags": ["positive"],
            "priority": "p0",
            "risk": "read_only",
            "generation_note": "required text"
        }]
    }))
    .unwrap_or_default();
    let definitions = serde_json::to_string_pretty(&definitions).unwrap_or_default();

    // 先替换普通占位符，最后替换 definitions，避免服务端 JSON 中的
    // `{{max}}` / `{{example}}` 被二次替换。
    template
        .replace("{{max}}", &options.max_total.min(100).to_string())
        .replace("{{example}}", &example)
        .replace("{{definitions}}", &definitions)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::models::{
        CapabilitySnapshot, PromptInfo, ResourceInfo, ToolInfo,
    };
    use chrono::Utc;
    use serde_json::json;

    fn snapshot() -> CapabilitySnapshot {
        CapabilitySnapshot {
            server_id: "s1".to_string(),
            tools: vec![ToolInfo {
                name: "echo".to_string(),
                title: None,
                description: Some("回显".to_string()),
                input_schema: Some(json!({"type": "object"})),
                output_schema: None,
                annotations: None,
            }],
            resources: vec![ResourceInfo {
                uri: "mock://hello".to_string(),
                name: "hello".to_string(),
                title: None,
                description: None,
                mime_type: None,
                size: None,
                annotations: None,
            }],
            resource_templates: Vec::new(),
            prompts: vec![PromptInfo {
                name: "greet".to_string(),
                title: None,
                description: None,
                arguments: Vec::new(),
            }],
            fetched_at: Utc::now(),
            stale: false,
            warnings: Vec::new(),
        }
    }

    #[test]
    fn prompt_contains_definitions_and_guard() {
        let prompt = build_prompt(&snapshot(), &GenerationOptions::default(), Locale::ZhCn);
        assert!(prompt.contains("不可信的服务端定义"));
        assert!(prompt.contains("echo"));
        assert!(prompt.contains("rejected"));
        assert!(!prompt.contains("Bearer "));
    }

    #[test]
    fn english_prompt_keeps_guard_and_english_example() {
        let prompt = build_prompt(&snapshot(), &GenerationOptions::default(), Locale::EnUs);
        assert!(prompt.contains("untrusted server definition"));
        assert!(prompt.contains("positive baseline"));
        assert!(prompt.contains("rejected"));
        assert!(!prompt.contains("不可信"));
    }
}
