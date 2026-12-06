import type { ReactNode } from "react";

/** 在文本中高亮所有大小写不敏感的关键词命中 */
export function HighlightText({
  text,
  keyword,
}: {
  text: string;
  keyword: string;
}) {
  const needle = keyword.trim();
  if (!needle) return <>{text}</>;

  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let index = lowerText.indexOf(lowerNeedle);

  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index));
    parts.push(
      <mark
        key={index}
        className="rounded-sm bg-amber-100 px-0.5 text-inherit"
      >
        {text.slice(index, index + needle.length)}
      </mark>,
    );
    cursor = index + needle.length;
    index = lowerText.indexOf(lowerNeedle, Math.max(cursor, index + 1));
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}
