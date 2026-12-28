import { useT } from "../../i18n";
import { tagLabelKey } from "../../lib/testingLabels";

interface Props {
  tags: string[];
}

/** 标签徽章：内置 tag 本地化展示，未知/自定义 tag 原样显示，title 保留原始值。 */
export function TagChips({ tags }: Props) {
  const { t } = useT();
  if (tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((tag, index) => {
        const key = tagLabelKey(tag);
        return (
          <span
            key={`${tag}-${index}`}
            title={tag}
            className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[10px] leading-none text-slate-600"
          >
            {key ? t(key) : tag}
          </span>
        );
      })}
    </span>
  );
}
