//! MCP Tester - MCP 服务接口测试桌面工具
//!
//! 模块划分见各模块注释。

mod bootstrap;
mod commands;
pub mod core;
mod credentials;
pub mod i18n;
pub mod loadtest;
mod logging;
pub mod mcp;
pub mod storage;
pub mod testing;

use std::sync::Arc;

use tauri::Manager;

use commands::AppState;
use mcp::models::RuntimeSettings;

/// setup 闭包错误转换辅助
fn setup_error(e: impl std::fmt::Display) -> Box<dyn std::error::Error> {
    e.to_string().into()
}

/// headless 启动自检。
///
/// 仅验证数据目录解析、日志初始化与数据库迁移；不启动 Tauri/WebView2，
/// 不初始化凭据、配置文件 seed、事件转发或自动连接。仅用于打包 smoke，
/// 要求显式设置 `MCPTESTER_DATA_DIR`。
pub fn smoke_test() -> std::process::ExitCode {
    match run_smoke_test() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("MCPTESTER_SMOKE_FAILED: {error:#}");
            std::process::ExitCode::FAILURE
        }
    }
}

fn run_smoke_test() -> anyhow::Result<()> {
    let env_dir = std::env::var_os("MCPTESTER_DATA_DIR")
        .map(std::path::PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| anyhow::anyhow!("smoke-test requires MCPTESTER_DATA_DIR"))?;
    let exe = std::env::current_exe()?;
    let exe_dir = exe
        .parent()
        .ok_or_else(|| anyhow::anyhow!("cannot locate exe directory"))?;

    // env 分支会提前返回，app_data 参数仅作占位。
    let paths = bootstrap::paths::resolve(
        exe_dir,
        std::path::Path::new("."),
        std::path::Path::new("."),
        Some(&env_dir),
    )?;
    let _log_guard = logging::init(&paths.log_dir)?;

    let db = storage::Database::open(&paths.data_dir.join("mcptester.db"))?;
    db.migrate()?;

    tracing::info!(
        data_dir = %paths.data_dir.display(),
        source = paths.source.as_str(),
        "MCPTESTER_SMOKE_OK"
    );
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 运行目录：便携模式（exe 旁 mcptester.portable）/ MCPTESTER_DATA_DIR / AppData
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|path| path.parent().map(std::path::Path::to_path_buf))
                .ok_or_else(|| crate::i18n::t("startup.program_dir_missing"))
                .map_err(setup_error)?;
            let app_data_dir = app.path().app_data_dir().map_err(setup_error)?;
            let app_local_data_dir = app.path().app_local_data_dir().map_err(setup_error)?;
            let env_data_dir = std::env::var_os("MCPTESTER_DATA_DIR").map(std::path::PathBuf::from);
            let paths = bootstrap::paths::resolve(
                &exe_dir,
                &app_data_dir,
                &app_local_data_dir,
                env_data_dir.as_deref(),
            )
            .map_err(setup_error)?;
            if let Some(warning) = &paths.warning {
                tracing::warn!(warning = %warning, "启动目录回退");
            }
            std::fs::create_dir_all(&paths.data_dir).map_err(setup_error)?;
            std::fs::create_dir_all(&paths.log_dir).map_err(setup_error)?;

            // 日志目录（便携模式下位于 data/logs）
            let log_guard = logging::init(&paths.log_dir).map_err(setup_error)?;
            app.manage(log_guard);

            // 凭据存储：初始化平台凭据库并自检持久化能力
            if let Err(e) = credentials::init_store() {
                tracing::warn!("凭据存储初始化失败：{e}");
            }
            tracing::info!(status = ?credentials::persistence_status(), "凭据存储状态自检");

            // 数据库：打开 + 版本化迁移
            let db = storage::Database::open(&paths.data_dir.join("mcptester.db"))
                .map_err(setup_error)?;
            db.migrate().map_err(setup_error)?;

            // 语言初始化必须在 config_file::seed 之前：先写回 settings，
            // 避免新库 seed 出的 servers 在下次启动时被误判为旧库。
            let locale = resolve_startup_locale(&db);
            i18n::set_locale(locale);

            let oauth = mcp::oauth::OAuthService::new(db.clone(), paths.portable);
            let manager = Arc::new(mcp::ConnectionManager::new(
                RuntimeSettings::default(),
                Some(oauth.clone()),
            ));
            let input = manager.input().clone();
            let state = AppState {
                db,
                manager,
                input,
                oauth,
                data_dir: paths.data_dir.clone(),
                log_dir: paths.log_dir.clone(),
                portable: paths.portable,
                data_dir_source: paths.source.as_str().to_string(),
                test_run: Arc::new(tokio::sync::Mutex::new(None)),
                load_run: Arc::new(tokio::sync::Mutex::new(None)),
                run_slot: Arc::new(std::sync::Mutex::new(None)),
            };

            // 启动配置 seed：只补充缺失项，不覆盖用户修改
            let resource_dir = app.path().resource_dir().ok();
            let report = bootstrap::config_file::seed(&state, resource_dir.as_deref(), false);
            match report.status.as_str() {
                "applied" => tracing::info!(
                    path = ?report.path,
                    added = report.added,
                    skipped = report.skipped,
                    "启动配置已应用"
                ),
                "partial" | "error" => tracing::warn!(
                    path = ?report.path,
                    added = report.added,
                    failed = report.failed.len(),
                    "启动配置应用失败或不完整"
                ),
                _ => tracing::info!(path = ?report.path, "未发现启动配置文件"),
            }

            // 启动自检：重试待清理的 keyring 条目 + 清理孤儿索引
            commands::server::startup_secret_check(&state);

            // 回收上次异常退出留下的测试运行
            if let Err(e) = state
                .db
                .with_write_blocking(|conn| storage::test_repo::recover_interrupted_runs(conn))
            {
                tracing::warn!(error = %e, "测试运行回收失败");
            }
            if let Err(e) = state
                .db
                .with_write_blocking(|conn| storage::load_repo::recover_interrupted_runs(conn))
            {
                tracing::warn!(error = %e, "压测运行回收失败");
            }

            // 启动保留清理（历史天数 / 条数 / 落盘目录上限）
            run_retention_cleanup(&state);

            app.manage(state);

            // 前端事件转发（连接状态 / 通知 / stderr）
            commands::events::spawn_event_forwarder(app.handle().clone());

            // 启动配置要求时，后台连接默认服务器
            bootstrap::config_file::spawn_auto_connect(app.handle().clone());

            tracing::info!(version = env!("CARGO_PKG_VERSION"), "MCP Tester 启动完成");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system::get_app_info,
            commands::system::open_data_dir,
            commands::system::open_config_dir,
            commands::bootstrap::reload_bootstrap_config,
            commands::server::list_servers,
            commands::server::get_server,
            commands::server::duplicate_server,
            commands::server::add_server,
            commands::server::update_server,
            commands::server::update_server_meta,
            commands::server::reorder_servers,
            commands::server::delete_server,
            commands::server::connect_server,
            commands::server::disconnect_server,
            commands::server::reconnect_server,
            commands::server::get_connection_states,
            commands::capability::get_capabilities,
            commands::capability::refresh_capabilities,
            commands::capability_export::preview_capability_export,
            commands::capability_export::export_capability_export,
            commands::events::get_wire_log,
            commands::events::clear_wire_log,
            commands::events::export_wire_log,
            commands::call::call_tool,
            commands::call::read_resource,
            commands::call::get_prompt,
            commands::call::cancel_call,
            commands::input::respond_input,
            commands::input::cancel_input,
            commands::input::list_pending_inputs,
            commands::call::probe_server,
            commands::history::list_call_records,
            commands::history::list_recent_call_params,
            commands::history::list_param_history,
            commands::history::get_call_params,
            commands::history::get_call_record,
            commands::history::get_full_result_path,
            commands::history::read_full_result,
            commands::history::delete_call_records,
            commands::history::clear_call_records,
            commands::history::export_call_records,
            commands::history::preview_export_call_records,
            commands::interface_usage::list_interface_usage,
            commands::interface_usage::record_interface_usage,
            commands::interface_usage::set_interface_pinned,
            commands::interface_usage::clear_interface_usage,
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::settings::set_locale,
            commands::import_export::import_servers,
            commands::import_export::import_servers_from_file,
            commands::import_export::export_servers,
            commands::import_export::preview_export_servers,
            commands::import_export::get_server_json,
            commands::server::test_server_connection,
            commands::oauth::start_oauth_login,
            commands::oauth::cancel_oauth_login,
            commands::oauth::get_oauth_status,
            commands::oauth::logout_oauth,
            commands::oauth::clear_oauth_registration,
            commands::oauth::get_oauth_diagnostics,
            commands::oauth::refresh_oauth_token,
            commands::oauth::get_oauth_access_token,
            commands::testing::list_test_suites,
            commands::testing::get_test_suite,
            commands::testing::create_test_suite,
            commands::testing::update_test_suite,
            commands::testing::rebind_test_suite,
            commands::testing::delete_test_suite,
            commands::testing::list_test_cases,
            commands::testing::create_test_cases,
            commands::testing::update_test_case,
            commands::testing::delete_test_cases,
            commands::testing::duplicate_test_case,
            commands::testing::reorder_test_cases,
            commands::testing::generate_test_cases,
            commands::testing::save_generated_cases,
            commands::testing::run_test_suite,
            commands::testing::run_test_cases,
            commands::testing::cancel_test_run,
            commands::testing::get_active_test_run,
            commands::testing::list_test_runs,
            commands::testing::get_test_run,
            commands::testing::list_test_run_cases,
            commands::testing::get_test_run_case,
            commands::testing::set_test_baseline,
            commands::testing::compare_test_runs,
            commands::testing::rerun_failed_test_cases,
            commands::testing::export_test_report,
            commands::testing::get_contract_snapshot,
            commands::testing::diff_contract,
            commands::testing::save_call_as_case,
            commands::testing::export_test_suite,
            commands::testing::import_test_cases,
            commands::testing::import_llm_test_cases,
            commands::testing::export_llm_prompt,
            commands::loadtest::preview_load_test,
            commands::loadtest::start_load_test,
            commands::loadtest::cancel_load_test,
            commands::loadtest::get_active_load_test,
            commands::loadtest::list_load_runs,
            commands::loadtest::get_load_run,
            commands::loadtest::export_load_run,
        ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 启动期语言初始化：写失败时降级到纯读，避免前端英文、后端中文的分裂。
fn resolve_startup_locale(db: &storage::Database) -> i18n::Locale {
    match db.with_write_blocking(storage::settings_repo::initialize_locale) {
        Ok(locale) => locale,
        Err(error) => {
            tracing::warn!(error = %error, "语言设置初始化失败，使用只读回退");
            db.with_read_blocking(storage::settings_repo::resolve_locale)
                .unwrap_or(i18n::Locale::EnUs)
        }
    }
}

/// 启动保留清理（失败仅告警）
fn run_retention_cleanup(state: &AppState) {
    let settings = state
        .db
        .with_read_blocking(storage::settings_repo::get)
        .unwrap_or_default();
    let results_dir = state.data_dir.join("results");
    let reports_dir = state.data_dir.join("reports");
    match state.db.with_write_blocking(|conn| {
        let (manual, files_a) = storage::call_repo::cleanup_origin(
            conn,
            &results_dir,
            Some("manual"),
            settings.history_retention_days,
            settings.history_max_rows,
        )?;
        let (test, files_b) = storage::call_repo::cleanup_origin(
            conn,
            &results_dir,
            Some("test"),
            settings.test_call_retention_days,
            settings.test_call_max_rows,
        )?;
        let runs = storage::test_repo::cleanup_runs(
            conn,
            &reports_dir,
            settings.test_run_retention_days,
            settings.test_run_max_rows,
        )?;
        let load_runs = storage::load_repo::cleanup_runs(
            conn,
            settings.load_run_retention_days,
            settings.load_run_max_rows,
        )?;
        Ok((manual + test, files_a + files_b, runs, load_runs))
    }) {
        Ok((records, files, runs, load_runs))
            if records > 0 || files > 0 || runs > 0 || load_runs > 0 =>
        {
            tracing::info!(
                records,
                files,
                runs,
                load_runs,
                "历史/测试/压测保留清理完成"
            );
        }
        Ok(_) => {}
        Err(e) => tracing::warn!(error = %e, "历史/测试/压测保留清理失败"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_locale_initializes_before_seed_and_stays_en() {
        let dir = tempfile::tempdir().expect("临时目录创建失败");
        let db = storage::Database::open(&dir.path().join("test.db")).expect("数据库打开失败");
        db.migrate().expect("迁移失败");

        // 新库：先初始化 en-US，再模拟 seed 插入 server；再次启动仍英文。
        assert_eq!(resolve_startup_locale(&db), i18n::Locale::EnUs);
        db.with_write_blocking(|conn| {
            conn.execute(
                "INSERT INTO servers (id, name, transport, config_json, created_at, updated_at)
                 VALUES ('seed', 'Seed', 'stdio', '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                [],
            )?;
            Ok(())
        })
        .expect("插入 seed server 失败");
        assert_eq!(resolve_startup_locale(&db), i18n::Locale::EnUs);
    }
}
