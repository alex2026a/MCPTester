//! 全局 locale 切换放在独立集成测试进程，避免与单元测试并发污染。

use mcptester_lib::i18n::{current, set_locale, t, Locale};

#[test]
fn set_locale_affects_current_locale_and_translate() {
    let previous = current();
    set_locale(Locale::EnUs);
    assert_eq!(current(), Locale::EnUs);
    assert_eq!(t("common.operation_failed"), "Operation failed");

    set_locale(Locale::ZhCn);
    assert_eq!(current(), Locale::ZhCn);
    assert_eq!(t("common.operation_failed"), "操作失败");

    set_locale(previous);
}
