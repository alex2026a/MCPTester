//! 中文残留扫描（v0.8.0）。
//!
//! 规则：产品代码（`src/`，排除 `bin/` 与 `#[cfg(test)] mod tests`）中的
//! 中文字面量必须走 i18n。日志、注释、测试、内部不变量与明确的技术标识
//! 在下方 allowlist 中列出；`#[error]` 仅用于 `Display`（日志/测试），
//! 用户可见消息由各类型的 `message()` 走 i18n。

use std::fs;
use std::path::{Path, PathBuf};

const CJK_RANGES: &[(u32, u32)] = &[
    (0x3000, 0x303f),
    (0x4e00, 0x9fff),
    (0xff00, 0xffef),
];

fn has_cjk(text: &str) -> bool {
    text.chars().any(|ch| {
        let code = ch as u32;
        CJK_RANGES
            .iter()
            .any(|(start, end)| (*start..=*end).contains(&code))
    })
}

fn strip_line_comment(line: &str) -> &str {
    let mut in_string = false;
    let mut escaped = false;
    let bytes = line.as_bytes();
    for index in 0..bytes.len().saturating_sub(1) {
        let ch = bytes[index] as char;
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        if ch == '"' {
            in_string = true;
        } else if ch == '/' && bytes[index + 1] == b'/' {
            return &line[..index];
        }
    }
    line
}

fn paren_delta(line: &str) -> i32 {
    let mut delta = 0;
    let mut in_string = false;
    let mut escaped = false;
    for ch in line.chars() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '(' => delta += 1,
            ')' => delta -= 1,
            _ => {}
        }
    }
    delta
}

fn is_log_macro(line: &str) -> bool {
    [
        "tracing::",
        "debug!",
        "info!",
        "warn!",
        "error!",
        "log::",
        "println!",
        "eprintln!",
        "dbg!",
    ]
    .iter()
    .any(|pattern| line.contains(pattern))
}

fn is_internal_macro(line: &str) -> bool {
    [
        ".expect(",
        "expect(",
        "panic!(",
        "assert!",
        "assert_eq!",
        "assert_ne!",
        "unreachable!(",
        "todo!(",
        "unimplemented!(",
    ]
    .iter()
    .any(|pattern| line.contains(pattern))
}

fn is_allowed_technical(line: &str) -> bool {
    [
        // 服务端标签（生产）是技术标识
        "\"生产\"",
        // Display/日志中的技术分隔符与原因（用户可见文案由 message()/i18n 提供）
        "format!(\"：{text}\")",
        "\"连接已关闭\"",
        "format!(\"发送失败：{e}\")",
        "\"请求已取消\"",
        "format!(\"SSE endpoint：{endpoint}\")",
        // 中文 LLM 模板中的示例名称（仅 Locale::ZhCn 分支）
        "Locale::ZhCn =>",
        // 数据库锁中毒属于内部不变量
        "\"数据库写锁异常\"",
        "\"数据库读锁异常\"",
    ]
    .iter()
    .any(|pattern| line.contains(pattern))
}

fn collect_rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).expect("读取 Rust 源码目录失败") {
        let path = entry.expect("读取目录项失败").path();
        if path.is_dir() {
            if path.file_name().is_some_and(|name| name == "bin") {
                continue;
            }
            collect_rust_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

fn scan_file(path: &Path) -> Vec<String> {
    let text = fs::read_to_string(path).expect("读取 Rust 源文件失败");
    let mut violations = Vec::new();
    let mut pending_test = false;
    let mut log_depth = 0i32;
    let mut in_block_comment = false;

    for (index, raw) in text.lines().enumerate() {
        let mut line = raw;
        if in_block_comment {
            if let Some(end) = line.find("*/") {
                line = &line[end + 2..];
                in_block_comment = false;
            } else {
                continue;
            }
        }
        if let Some(start) = line.find("/*")
            && !line[..start].contains('"')
        {
            if line[start..].contains("*/") {
                line = &line[..start];
            } else {
                line = &line[..start];
                in_block_comment = true;
            }
        }
        let line = strip_line_comment(line).trim();
        if line.is_empty()
            || line.starts_with("//")
            || line.starts_with("///")
            || line.starts_with("//!")
            || line.starts_with('*')
        {
            continue;
        }

        if line.starts_with("#[cfg(test)]") {
            pending_test = true;
        }
        if pending_test && line.starts_with("mod tests") {
            // 测试模块按项目约定位于文件末尾；跳过其余内容。
            break;
        }

        if log_depth > 0 || is_log_macro(line) {
            log_depth += paren_delta(line);
            if log_depth < 0 {
                log_depth = 0;
            }
            continue;
        }
        if line.starts_with("#[error(") || is_internal_macro(line) {
            continue;
        }
        if is_allowed_technical(line) {
            continue;
        }
        if has_cjk(line) {
            violations.push(format!(
                "{}:{} {}",
                path.display(),
                index + 1,
                line
            ));
        }
    }
    violations
}

#[test]
fn rust_product_code_has_no_cjk_literals() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    collect_rust_files(&manifest.join("src"), &mut files);
    let mut violations: Vec<String> = files.iter().flat_map(|path| scan_file(path)).collect();
    violations.sort();
    assert!(
        violations.is_empty(),
        "发现未走 i18n 的中文字面量：\n{}",
        violations.join("\n")
    );
}

#[test]
fn english_catalog_has_no_cjk() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("locales/en-US.json");
    let text = fs::read_to_string(&path).expect("读取英文 catalog 失败");
    let violations: Vec<String> = text
        .lines()
        .enumerate()
        .filter(|(_, line)| has_cjk(line))
        .map(|(index, line)| format!("en-US.json:{} {}", index + 1, line.trim()))
        .collect();
    assert!(
        violations.is_empty(),
        "英文 catalog 含中文/全角标点：\n{}",
        violations.join("\n")
    );
}
