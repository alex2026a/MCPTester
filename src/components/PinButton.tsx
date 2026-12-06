import { useT } from "../i18n";

export interface PinButtonProps {
  pinned: boolean;
  disabled?: boolean;
  onToggle: () => void;
  className?: string;
  /** 附加提示（通常是接口名），不进入可访问名 */
  title?: string;
}

/** 收藏/取消收藏按钮；列表行与详情标题共用 */
export function PinButton({
  pinned,
  disabled = false,
  onToggle,
  className = "",
  title,
}: PinButtonProps) {
  const { t } = useT();
  const label = pinned ? t("explorer.unpin") : t("explorer.pin");

  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pinned}
      disabled={disabled}
      title={title ? `${label} · ${title}` : label}
      className={`rounded px-1 text-base leading-none transition-colors ${
        pinned
          ? "text-amber-500 hover:text-amber-600"
          : "text-slate-300 hover:text-amber-500"
      } disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      {pinned ? "★" : "☆"}
    </button>
  );
}
