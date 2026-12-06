//! 应用内 i18n（v0.8.0）。
//!
//! - 前端 catalog 在 `src/i18n/`；本模块服务 Rust 生成的错误、报告与提示词。
//! - `translate_at` 是纯函数，报告/LLM/测试显式传 `Locale`；`t/ta/tn` 读全局。
//! - 全局默认 `ZhCn`：未初始化 locale 的单元/集成测试仍断言中文；
//!   `lib.rs` 启动时按设置调用 `set_locale`，生产实际为 `en-US`。
//! - 缺失当前 locale 时回退 `en-US`，再回退 key；英文界面不会回退中文。

use std::sync::{OnceLock, RwLock};

use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Locale {
    EnUs,
    ZhCn,
}

impl Locale {
    pub const fn as_str(self) -> &'static str {
        match self {
            Locale::EnUs => "en-US",
            Locale::ZhCn => "zh-CN",
        }
    }
}

/// 严格解析：仅接受已知语言标记；用于 `set_locale`。
pub fn parse_locale_strict(value: &str) -> Option<Locale> {
    match value.trim().to_ascii_lowercase().as_str() {
        "en" | "en-us" => Some(Locale::EnUs),
        "zh" | "zh-cn" | "zh-hans" => Some(Locale::ZhCn),
        _ => None,
    }
}

/// 宽松解析：读取 settings/历史值时非法值归一为 `en-US`。
pub fn parse_locale(value: &str) -> Locale {
    parse_locale_strict(value).unwrap_or(Locale::EnUs)
}

static LOCALE: OnceLock<RwLock<Locale>> = OnceLock::new();

fn locale_cell() -> &'static RwLock<Locale> {
    LOCALE.get_or_init(|| RwLock::new(Locale::ZhCn))
}

pub fn current() -> Locale {
    *locale_cell()
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn set_locale(locale: Locale) {
    *locale_cell()
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = locale;
}

const ZH_JSON: &str = include_str!("../locales/zh-CN.json");
const EN_JSON: &str = include_str!("../locales/en-US.json");

static ZH_CATALOG: OnceLock<Value> = OnceLock::new();
static EN_CATALOG: OnceLock<Value> = OnceLock::new();

fn catalog(locale: Locale) -> &'static Value {
    match locale {
        Locale::ZhCn => ZH_CATALOG
            .get_or_init(|| serde_json::from_str(ZH_JSON).expect("zh-CN locale JSON 解析失败")),
        Locale::EnUs => EN_CATALOG
            .get_or_init(|| serde_json::from_str(EN_JSON).expect("en-US locale JSON 解析失败")),
    }
}

fn lookup(catalog: &'static Value, key: &str) -> Option<&'static str> {
    let mut current = catalog;
    for part in key.split('.') {
        current = current.get(part)?;
    }
    current.as_str()
}

fn interpolate(template: &str, args: &[(&str, String)]) -> String {
    let mut text = template.to_string();
    for (name, value) in args {
        // str::replace 是字面量替换，不会展开 `$`/`\`。
        text = text.replace(&format!("{{{{{name}}}}}"), value);
    }
    text
}

/// 纯函数：按 locale 查找并插值；缺失当前 locale 回退 en-US，再回退 key。
pub fn translate_at(locale: Locale, key: &str, args: &[(&str, String)]) -> String {
    let text = lookup(catalog(locale), key)
        .or_else(|| lookup(catalog(Locale::EnUs), key))
        .unwrap_or(key);
    interpolate(text, args)
}

/// 纯函数：英文 count=1 用 `_one`，其余用 `_other`；中文只用 `_other`。
pub fn translate_plural_at(locale: Locale, key: &str, count: u64) -> String {
    let suffix = if locale == Locale::EnUs && count == 1 {
        "one"
    } else {
        "other"
    };
    let plural = format!("{key}_{suffix}");
    let other = format!("{key}_other");
    let args = [("count", count.to_string())];
    let text = lookup(catalog(locale), &plural)
        .or_else(|| lookup(catalog(Locale::EnUs), &plural))
        .or_else(|| lookup(catalog(locale), &other))
        .or_else(|| lookup(catalog(Locale::EnUs), &other))
        .or_else(|| lookup(catalog(locale), key))
        .or_else(|| lookup(catalog(Locale::EnUs), key))
        .unwrap_or(plural.as_str());
    interpolate(text, &args)
}

pub fn t(key: &str) -> String {
    translate_at(current(), key, &[])
}

pub fn ta(key: &str, args: &[(&str, String)]) -> String {
    translate_at(current(), key, args)
}

pub fn tn(key: &str, count: u64) -> String {
    translate_plural_at(current(), key, count)
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use regex::Regex;

    use super::*;

    fn collect_leaves(value: &Value, prefix: &str, out: &mut BTreeMap<String, String>) {
        match value {
            Value::Object(map) => {
                for (key, child) in map {
                    let path = if prefix.is_empty() {
                        key.clone()
                    } else {
                        format!("{prefix}.{key}")
                    };
                    collect_leaves(child, &path, out);
                }
            }
            Value::String(text) => {
                out.insert(prefix.to_string(), text.clone());
            }
            other => panic!("locale catalog 只允许对象/字符串：{other:?}"),
        }
    }

    fn leaves(json: &str) -> BTreeMap<String, String> {
        let value: Value = serde_json::from_str(json).expect("catalog JSON 解析失败");
        let mut out = BTreeMap::new();
        collect_leaves(&value, "", &mut out);
        out
    }

    fn placeholders(text: &str) -> BTreeSet<String> {
        let regex = Regex::new(r"\{\{\s*([A-Za-z0-9_]+)\s*\}\}").expect("占位符正则");
        regex
            .captures_iter(text)
            .filter_map(|caps| caps.get(1).map(|m| m.as_str().to_string()))
            .collect()
    }

    fn contains_cjk(text: &str) -> bool {
        text.chars().any(|ch| {
            let code = ch as u32;
            (0x3000..=0x303f).contains(&code)
                || (0x4e00..=0x9fff).contains(&code)
                || (0xff00..=0xffef).contains(&code)
        })
    }

    #[test]
    fn parse_locale_accepts_variants() {
        assert_eq!(parse_locale_strict("en"), Some(Locale::EnUs));
        assert_eq!(parse_locale_strict("en-US"), Some(Locale::EnUs));
        assert_eq!(parse_locale_strict("zh"), Some(Locale::ZhCn));
        assert_eq!(parse_locale_strict("zh-CN"), Some(Locale::ZhCn));
        assert_eq!(parse_locale_strict("zh-Hans"), Some(Locale::ZhCn));
        assert_eq!(parse_locale_strict("fr"), None);
        assert_eq!(parse_locale("fr"), Locale::EnUs);
    }

    #[test]
    fn catalogs_have_same_keys() {
        let zh = leaves(ZH_JSON);
        let en = leaves(EN_JSON);
        assert_eq!(
            zh.keys().collect::<Vec<_>>(),
            en.keys().collect::<Vec<_>>()
        );
    }

    #[test]
    fn catalogs_have_same_placeholders() {
        let zh = leaves(ZH_JSON);
        let en = leaves(EN_JSON);
        for (key, text) in &zh {
            assert_eq!(
                placeholders(text),
                placeholders(en.get(key).expect("英文缺少 key")),
                "占位符不一致：{key}"
            );
        }
    }

    #[test]
    fn english_catalog_has_no_cjk() {
        for (key, text) in leaves(EN_JSON) {
            assert!(!contains_cjk(&text), "英文 catalog 含中文：{key}={text}");
        }
    }

    #[test]
    fn interpolates_and_falls_back() {
        assert_eq!(
            translate_at(
                Locale::EnUs,
                "settings.invalid_locale",
                &[("locale", "fr".to_string())]
            ),
            "Unsupported language: fr"
        );
        assert_eq!(
            translate_at(Locale::ZhCn, "common.operation_failed", &[]),
            "操作失败"
        );
        assert_eq!(translate_at(Locale::EnUs, "missing.key", &[]), "missing.key");
    }

    #[test]
    fn plural_handles_zero_one_other() {
        assert_eq!(
            translate_plural_at(Locale::EnUs, "common.item_count", 0),
            "0 items"
        );
        assert_eq!(
            translate_plural_at(Locale::EnUs, "common.item_count", 1),
            "1 item"
        );
        assert_eq!(
            translate_plural_at(Locale::EnUs, "common.item_count", 2),
            "2 items"
        );
        assert_eq!(
            translate_plural_at(Locale::ZhCn, "common.item_count", 1),
            "1 项"
        );
    }
}
