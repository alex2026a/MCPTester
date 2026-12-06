import { useT } from "../../i18n";
import type { LoadStage } from "../../types/loadtest";
import {
  buildStageBands,
  formatShortDuration,
  niceTicks,
  totalDurationMs,
} from "./chart";

interface Props {
  stages: LoadStage[];
  height?: number;
}

/** 新建压测的阶段目标 VU 曲线预览：支持瞬时阶梯与入口线性爬坡。 */
export function StageProfileChart({ stages, height = 96 }: Props) {
  const { t } = useT();
  const bands = buildStageBands(stages);
  const totalMs = totalDurationMs(stages);
  const maxVus = Math.max(1, ...bands.map((band) => band.targetVus));
  const y = niceTicks(maxVus, 3, true);

  if (bands.length === 0 || totalMs <= 0) {
    return (
      <div
        data-testid="stage-profile-chart"
        className="flex items-center justify-center rounded border border-slate-200 bg-white p-2 text-xs text-slate-400"
        style={{ height }}
      >
        {t("stageProfile.empty")}
      </div>
    );
  }

  const points: { x: number; y: number }[] = [];
  let previousVus = 0;
  for (const band of bands) {
    const x0 = (band.startMs / totalMs) * 100;
    const x1 = (band.endMs / totalMs) * 100;
    const yPrevious = 100 - (previousVus / y.max) * 100;
    const yTarget = 100 - (band.targetVus / y.max) * 100;
    if (points.length === 0) {
      points.push({ x: x0, y: yPrevious });
    }
    if (band.rampMs > 0) {
      const xRamp = ((band.startMs + band.rampMs) / totalMs) * 100;
      points.push({ x: x0, y: yPrevious });
      points.push({ x: xRamp, y: yTarget });
      points.push({ x: x1, y: yTarget });
    } else {
      points.push({ x: x0, y: yPrevious });
      points.push({ x: x0, y: yTarget });
      points.push({ x: x1, y: yTarget });
    }
    previousVus = band.targetVus;
  }
  const lastPoint = points[points.length - 1];
  const firstPoint = points[0];
  const areaPoints = [
    ...points,
    { x: lastPoint.x, y: 100 },
    { x: firstPoint.x, y: 100 },
  ];
  const labels = bands
    .map((band) => {
      if (band.rampMs > 0 && band.fromVus !== band.targetVus) {
        return t("profileDialog.stageRampLabel", {
          index: band.index + 1,
          from: band.fromVus,
          to: band.targetVus,
        });
      }
      return t("profileDialog.stageLabel", {
        index: band.index + 1,
        vus: band.targetVus,
      });
    })
    .join(t("common.listSeparator"));

  return (
    <div
      data-testid="stage-profile-chart"
      className="rounded border border-slate-200 bg-white p-2"
    >
      <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
        <span>{t("profileDialog.stagePreview")}</span>
        <span>VU</span>
      </div>
      <div className="flex">
        <div className="relative w-8 shrink-0" style={{ height }}>
          {y.ticks.map((value) => {
            const top = (1 - value / y.max) * 100;
            return (
              <span
                key={value}
                className="absolute right-1 text-[9px] text-slate-400"
                style={{
                  top: `${top}%`,
                  transform:
                    top === 0
                      ? "translateY(0)"
                      : top === 100
                        ? "translateY(-100%)"
                        : "translateY(-50%)",
                }}
              >
                {value}
              </span>
            );
          })}
        </div>
        <div
          className="relative min-w-0 flex-1"
          style={{ height }}
          role="img"
          aria-label={labels}
        >
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            {bands.map((band) => (
              <rect
                key={`band-${band.index}`}
                x={(band.startMs / totalMs) * 100}
                y={0}
                width={((band.endMs - band.startMs) / totalMs) * 100}
                height={100}
                fill={band.index % 2 === 0 ? "#f8fafc" : "#f1f5f9"}
              />
            ))}
            {y.ticks.map((value) => (
              <line
                key={`tick-${value}`}
                x1={0}
                x2={100}
                y1={100 - (value / y.max) * 100}
                y2={100 - (value / y.max) * 100}
                stroke="#e2e8f0"
                strokeWidth={0.4}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {bands.map((band) => (
              <line
                key={`boundary-${band.index}`}
                x1={(band.startMs / totalMs) * 100}
                x2={(band.startMs / totalMs) * 100}
                y1={0}
                y2={100}
                stroke="#cbd5e1"
                strokeWidth={0.5}
                strokeDasharray="2 2"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <polygon
              points={areaPoints
                .map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`)
                .join(" ")}
              fill="#e0f2fe"
              opacity={0.65}
            />
            <polyline
              points={points
                .map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`)
                .join(" ")}
              fill="none"
              stroke="#0284c7"
              strokeWidth={1.6}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {bands.map((band) => {
            const width = ((band.endMs - band.startMs) / totalMs) * 100;
            if (width < 4) return null;
            const full =
              band.rampMs > 0 && band.fromVus !== band.targetVus
                ? t("profileDialog.stageRampLabel", {
                    index: band.index + 1,
                    from: band.fromVus,
                    to: band.targetVus,
                  })
                : t("profileDialog.stageLabel", {
                    index: band.index + 1,
                    vus: band.targetVus,
                  });
            const short = t("profileDialog.stageLabelShort", {
              index: band.index + 1,
            });
            return (
              <span
                key={`label-${band.index}`}
                title={full}
                className="pointer-events-none absolute top-0.5 truncate px-0.5 text-[9px] text-slate-500"
                style={{
                  left: `${(band.startMs / totalMs) * 100}%`,
                  width: `${width}%`,
                }}
              >
                {width >= 12 ? full : short}
              </span>
            );
          })}
        </div>
      </div>
      <div className="mt-1 flex justify-between pl-8 text-[9px] text-slate-400">
        <span>{formatShortDuration(0)}</span>
        <span>{formatShortDuration(totalMs)}</span>
      </div>
    </div>
  );
}
