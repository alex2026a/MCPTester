// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    if std::env::args().any(|arg| arg == "--smoke-test") {
        return mcptester_lib::smoke_test();
    }

    mcptester_lib::run();
    std::process::ExitCode::SUCCESS
}
