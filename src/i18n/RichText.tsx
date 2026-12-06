/**
 * 内联富文本（v0.8.0）：把 `{{name}}` 占位符替换为 ReactNode。
 *
 * 仅用于少量含 `<code>`/`<strong>` 的文案；普通插值请用 `t(key, params)`。
 * 不拼接 HTML、不使用 dangerouslySetInnerHTML，参数中的标签按文本渲染。
 */
import { Fragment, type ReactNode } from "react";
import { useT } from "./index";
import type { MessageKey } from "./types";

export function RichText({
  id,
  values = {},
}: {
  id: MessageKey;
  values?: Record<string, ReactNode>;
}) {
  const { t } = useT();
  const text = t(id);
  const parts = text.split(/(\{\{\s*[A-Za-z0-9_]+\s*\}\})/g);
  return (
    <>
      {parts.map((part, index) => {
        const match = /^\{\{\s*([A-Za-z0-9_]+)\s*\}\}$/.exec(part);
        if (match && values[match[1]] !== undefined) {
          return <Fragment key={index}>{values[match[1]]}</Fragment>;
        }
        return part;
      })}
    </>
  );
}
