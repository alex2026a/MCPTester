import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";

type Placement = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

const MAX_LIST_HEIGHT = 240;
const MIN_LIST_WIDTH = 160;
const MIN_SPACE = 96;

export type ParamHistoryInputProps = {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** 历史建议值；不传或为空时保持普通输入框行为 */
  suggestions?: readonly string[];
  /** 数字字段只展示可解析为有限数字的建议，onChange 仍传出字符串 */
  kind?: "string" | "number";
  type?: "text" | "number" | "password";
  ariaLabel: string;
  ariaRequired?: boolean;
  ariaInvalid?: boolean;
  className?: string;
  autoComplete?: string;
  placeholder?: string;
};

/** 带历史值下拉建议的输入框（自定义 combobox，不依赖原生 datalist）。 */
export function ParamHistoryInput({
  value,
  onChange,
  onBlur,
  suggestions,
  kind = "string",
  type = "text",
  ariaLabel,
  ariaRequired,
  ariaInvalid,
  className,
  autoComplete,
  placeholder,
}: ParamHistoryInputProps) {
  const { t } = useT();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [placement, setPlacement] = useState<Placement | null>(null);

  const enabled = suggestions !== undefined && suggestions.length > 0;
  const options = useMemo(() => {
    if (!suggestions || suggestions.length === 0) return [];
    const query = value.trim().toLowerCase();
    return suggestions.filter((item) => {
      if (item === value) return false;
      if (
        kind === "number" &&
        (item.trim() === "" || !Number.isFinite(Number(item)))
      ) {
        return false;
      }
      if (filtering && query !== "") {
        return item.toLowerCase().includes(query);
      }
      return true;
    });
  }, [filtering, kind, suggestions, value]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setHighlight(-1);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && listRef.current?.contains(target)) {
        return;
      }
      close();
    };
    const onResize = () => close();
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  function computePlacement(): Placement | null {
    const input = inputRef.current;
    if (!input) return null;
    const rect = input.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const width = Math.min(
      Math.max(rect.width, MIN_LIST_WIDTH),
      viewportWidth - 16,
    );
    const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8));
    const spaceBelow = viewportHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < 160 && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(MIN_SPACE, Math.min(MAX_LIST_HEIGHT, available));
    return openUp
      ? { left, width, maxHeight, bottom: viewportHeight - rect.top + 4 }
      : { left, width, maxHeight, top: rect.bottom + 4 };
  }

  function closeList() {
    setOpen(false);
    setFiltering(false);
    setHighlight(-1);
  }

  function openList() {
    if (!enabled) return;
    setPlacement(computePlacement());
    setOpen(true);
  }

  function selectValue(next: string) {
    onChange(next);
    setOpen(false);
    setFiltering(false);
    setHighlight(-1);
  }

  function handleFocus() {
    if (!enabled) return;
    setFiltering(false);
    setHighlight(-1);
    setPlacement(computePlacement());
    setOpen(true);
  }

  function handleBlur() {
    closeList();
    onBlur?.();
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.value;
    onChange(next);
    if (composingRef.current || !enabled) return;
    setFiltering(true);
    setHighlight(-1);
    if (!open) setPlacement(computePlacement());
    setOpen(true);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composingRef.current) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!enabled) return;
      event.preventDefault();
      if (!open) {
        openList();
        setHighlight(
          event.key === "ArrowDown" ? 0 : Math.max(options.length - 1, -1),
        );
        return;
      }
      if (options.length === 0) return;
      setHighlight((current) => {
        if (event.key === "ArrowDown") {
          return current < 0 || current >= options.length - 1 ? 0 : current + 1;
        }
        return current <= 0 ? options.length - 1 : current - 1;
      });
      return;
    }
    if (event.key === "Enter") {
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        open &&
        highlight >= 0 &&
        options[highlight] !== undefined
      ) {
        event.preventDefault();
        selectValue(options[highlight]);
      }
      return;
    }
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        setHighlight(-1);
      }
      return;
    }
    if (event.key === "Tab" && open) {
      closeList();
    }
  }

  const showList = open && enabled && placement !== null && options.length > 0;

  return (
    <>
      <input
        ref={inputRef}
        type={type}
        role={enabled ? "combobox" : undefined}
        aria-expanded={enabled ? showList : undefined}
        aria-controls={showList ? listId : undefined}
        aria-autocomplete={enabled ? "list" : undefined}
        aria-activedescendant={
          showList && highlight >= 0
            ? `${listId}-option-${highlight}`
            : undefined
        }
        aria-label={ariaLabel}
        aria-required={ariaRequired}
        aria-invalid={ariaInvalid}
        autoComplete={autoComplete ?? (enabled ? "off" : undefined)}
        className={className}
        placeholder={placeholder}
        value={value}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onClick={() => {
          if (enabled && !open) {
            setFiltering(false);
            setHighlight(-1);
            openList();
          }
        }}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => {
          composingRef.current = true;
          setOpen(false);
          setHighlight(-1);
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          if (!enabled) return;
          setFiltering(true);
          setPlacement(computePlacement());
          setOpen(true);
          setHighlight(-1);
        }}
      />
      {showList
        ? createPortal(
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label={t("paramHistory.listAria", { field: ariaLabel })}
              className="fixed z-50 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 text-sm shadow-lg"
              style={{
                left: placement.left,
                width: placement.width,
                maxHeight: placement.maxHeight,
                top: placement.top,
                bottom: placement.bottom,
              }}
            >
              {options.map((option, index) => (
                <button
                  key={option}
                  id={`${listId}-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === highlight}
                  tabIndex={-1}
                  title={option}
                  className={`block w-full truncate px-2 py-1 text-left text-sm ${
                    index === highlight
                      ? "bg-sky-50 text-slate-900"
                      : "text-slate-700 hover:bg-slate-50"
                  }`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => selectValue(option)}
                >
                  {option.replace(/\s+/g, " ")}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
