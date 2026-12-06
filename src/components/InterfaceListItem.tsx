import type { Ref } from "react";
import { useT } from "../i18n";
import type {
  InterfaceEntry,
  InterfaceSearchHit,
} from "../lib/interfaceSearch";
import { HighlightText } from "./HighlightText";
import { PinButton } from "./PinButton";

export interface InterfaceListItemProps {
  item: InterfaceSearchHit | InterfaceEntry;
  selected: boolean;
  keyword: string;
  onSelect: () => void;
  /** 赋给主按钮，供 Explorer 滚动到选中项 */
  itemRef?: Ref<HTMLButtonElement>;
  /** 是否显示星标 */
  showPin?: boolean;
  pinned?: boolean;
  pinDisabled?: boolean;
  onTogglePin?: () => void;
}

function isSearchHit(
  item: InterfaceSearchHit | InterfaceEntry,
): item is InterfaceSearchHit {
  return "matchedIn" in item;
}

/** 接口列表项：分组列表与搜索结果共用 */
export function InterfaceListItem({
  item,
  selected,
  keyword,
  onSelect,
  itemRef,
  showPin = false,
  pinned = false,
  pinDisabled = false,
  onTogglePin,
}: InterfaceListItemProps) {
  const { t } = useT();
  const hit = isSearchHit(item) ? item : null;

  return (
    <div className="relative border-b border-slate-100 last:border-b-0">
      <button
        type="button"
        ref={itemRef}
        className={`block w-full px-3 py-2 text-left text-sm ${
          showPin ? "pr-8" : ""
        } ${selected ? "bg-slate-100" : "hover:bg-slate-50"}`}
        onClick={onSelect}
      >
      <div className="truncate text-slate-800">
        <HighlightText text={item.title} keyword={keyword} />
      </div>
      {hit?.matchedIn === "content" && hit.snippet ? (
        <div className="mt-0.5 flex items-start gap-1 text-xs text-slate-400">
          <span className="mt-px shrink-0 rounded bg-slate-100 px-1 text-[10px] leading-4 text-slate-500">
            {hit.contentLabel
              ? t(`explorer.contentLabel.${hit.contentLabel}`)
              : t("explorer.contentLabel.content")}
          </span>
          <span className="line-clamp-2 min-w-0 break-words">
            <HighlightText text={hit.snippet} keyword={keyword} />
          </span>
        </div>
      ) : item.subtitle ? (
        <div className="truncate text-xs text-slate-400">
          <HighlightText text={item.subtitle} keyword={keyword} />
        </div>
      ) : null}
      </button>
      {showPin && onTogglePin ? (
        <PinButton
          pinned={pinned}
          disabled={pinDisabled}
          onToggle={onTogglePin}
          title={item.title}
          className="absolute right-1 top-1/2 -translate-y-1/2"
        />
      ) : null}
    </div>
  );
}
