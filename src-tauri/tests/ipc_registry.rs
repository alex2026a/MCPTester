//! IPC 注册契约测试。
//!
//! 校验三件事：
//! - `src/commands/` 下所有 `#[tauri::command]` 函数都被 `generate_handler!` 注册；
//! - `generate_handler!` 中不存在过期/拼错的命令；
//! - 命令名唯一。
//!
//! 前端 `invoke` 与注册表的一致性由 `scripts/ipc-contract.mjs` 校验。

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use syn::visit::Visit;

fn command_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries =
        fs::read_dir(dir).unwrap_or_else(|e| panic!("读取目录失败 {}: {e}", dir.display()));
    for entry in entries {
        let path = entry.expect("读取目录项失败").path();
        if path.is_dir() {
            command_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

fn is_command_attr(attr: &syn::Attribute) -> bool {
    let segments: Vec<String> = attr
        .path()
        .segments
        .iter()
        .map(|s| s.ident.to_string())
        .collect();
    segments.len() == 2 && segments[0] == "tauri" && segments[1] == "command"
}

fn collect_command_fns(paths: &[PathBuf]) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for path in paths {
        let source = fs::read_to_string(path)
            .unwrap_or_else(|e| panic!("读取 {} 失败: {e}", path.display()));
        let file = syn::parse_file(&source)
            .unwrap_or_else(|e| panic!("解析 {} 失败: {e}", path.display()));
        for item in file.items {
            let syn::Item::Fn(item_fn) = item else {
                continue;
            };
            if item_fn.attrs.iter().any(is_command_attr) {
                let name = item_fn.sig.ident.to_string();
                assert!(
                    names.insert(name.clone()),
                    "重复的 #[tauri::command] {name}（{}）",
                    path.display()
                );
            }
        }
    }
    names
}

#[derive(Default)]
struct GenerateHandlerVisitor {
    entries: Vec<String>,
}

impl<'ast> Visit<'ast> for GenerateHandlerVisitor {
    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        if mac
            .path
            .segments
            .last()
            .is_some_and(|s| s.ident == "generate_handler")
        {
            let paths = mac
                .parse_body_with(|input: syn::parse::ParseStream| {
                    syn::punctuated::Punctuated::<syn::Path, syn::Token![,]>::parse_terminated(
                        input,
                    )
                })
                .expect("解析 generate_handler! 失败");
            for path in paths {
                let name = path
                    .segments
                    .last()
                    .expect("命令路径为空")
                    .ident
                    .to_string();
                self.entries.push(name);
            }
        }
        syn::visit::visit_macro(self, mac);
    }
}

fn collect_handler_entries(path: &Path) -> Vec<String> {
    let source =
        fs::read_to_string(path).unwrap_or_else(|e| panic!("读取 {} 失败: {e}", path.display()));
    let file =
        syn::parse_file(&source).unwrap_or_else(|e| panic!("解析 {} 失败: {e}", path.display()));
    let mut visitor = GenerateHandlerVisitor::default();
    visitor.visit_file(&file);
    visitor.entries
}

#[test]
fn command_functions_match_generate_handler() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    command_files(&manifest.join("src/commands"), &mut files);
    assert!(!files.is_empty(), "src/commands 下没有找到 Rust 文件");

    let commands = collect_command_fns(&files);
    let handlers = collect_handler_entries(&manifest.join("src/lib.rs"));

    assert!(!commands.is_empty(), "没有找到 #[tauri::command]");
    assert!(!handlers.is_empty(), "generate_handler! 没有条目");

    let handler_set: BTreeSet<String> = handlers.iter().cloned().collect();
    assert_eq!(
        handler_set.len(),
        handlers.len(),
        "generate_handler! 存在重复命令：{handlers:?}"
    );

    let missing_in_handler: Vec<_> = commands.difference(&handler_set).cloned().collect();
    let missing_in_commands: Vec<_> = handler_set.difference(&commands).cloned().collect();

    assert!(
        missing_in_handler.is_empty() && missing_in_commands.is_empty(),
        "IPC 注册不一致：\n  已定义未注册: {missing_in_handler:?}\n  已注册未定义: {missing_in_commands:?}"
    );
}
