import { useState } from "react";
import { useT } from "../../i18n";
import { formatNumber } from "../../i18n/format";
import {
  formatChartValue,
  formatShortDuration,
  niceTicks,
  sampleIndices,
  type StageBand,
} from "./chart";

export interface ChartSeries {
  label: string;
  color: string;
  values: number[];
  /** 计划/参考序列用虚线区分（例如目标 VU）。 */
  dashed?: boolean;
}

interface Props {
  series: ChartSeries[];
  /** 每个点的相对毫秒；缺省按 1s 间隔生成。 */
  times?: number[];
  /** 计划/实际总时长；<=0 时取最后一个时间点。 */
  xMaxMs?: number;
  height?: number;
  unit?: string;
  stages?: StageBand[];
  showStageLabels?: boolean;
  emptyText?: string;
}

const MAX_POINTS = 300;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function targetAtBand(band: StageBand, timeMs: number): number {
  if (band.rampMs <= 0) return band.targetVus;
  const offset = clamp(timeMs - band.startMs, 0, band.rampMs);
  return Math.floor(
    (band.fromVus * (band.rampMs - offset) + band.targetVus * offset) /
      band.rampMs,
  );
}

function LegendSwatch({ item }: { item: ChartSeries }) {
  if (item.dashed) {
    return (
      <span
        className="inline-block h-0 w-3 border-t-2 border-dashed"
        style={{ borderColor: item.color }}
      />
    );
  }
  return (
    <span
      className="inline-block h-1.5 w-3 rounded"
      style={{ backgroundColor: item.color }}
    />
  );
}

/** 内联 SVG 时序图：坐标轴、阶段带、hover tooltip（无图表依赖）。 */
export function SeriesChart({
  series,
  times,
  xMaxMs,
  height = 110,
  unit,
  stages,
  showStageLabels = false,
  emptyText,
}: Props) {
  const { t, locale } = useT();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const inputTimes = times ?? [];
  const pointCount = Math.max(
    0,
    inputTimes.length,
    ...series.map((item) => item.values.length),
  );
  const resolvedTimes = Array.from({ length: pointCount }, (_, index) => {
    const value = inputTimes[index];
    return Number.isFinite(value) ? Math.max(0, value) : index * 1000;
  });
  const resolvedValues = series.map((item) =>
    Array.from({ length: pointCount }, (_, index) => {
      const value = item.values[index];
      return Number.isFinite(value) ? Math.max(0, value) : null;
    }),
  );
  const indices = sampleIndices(pointCount, MAX_POINTS);
  const sampledTimes = indices.map((index) => resolvedTimes[index]);
  const sampledValues = resolvedValues.map((values) =>
    indices.map((index) => values[index]),
  );
  const finiteValues = sampledValues
    .flat()
    .filter((value): value is number => value !== null);
  const hasData = sampledTimes.length > 0 && finiteValues.length > 0;
  const dataMax =
    unit === "%" ? Math.max(1, ...finiteValues) : Math.max(0, ...finiteValues);
  const y = niceTicks(dataMax, 4, unit === "ms" || unit === "VU");
  const lastTime = sampledTimes[sampledTimes.length - 1] ?? 0;
  const xMax = Math.max(1000, xMaxMs && xMaxMs > 0 ? xMaxMs : lastTime);
  const bands = (stages ?? [])
    .map((band) => ({
      ...band,
      startMs: clamp(band.startMs, 0, xMax),
      endMs: clamp(band.endMs, 0, xMax),
    }))
    .filter((band) => band.endMs > band.startMs);
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ratio * xMax);
  const ariaLabel = series
    .map((item) => item.label)
    .join(t("common.listSeparator"));
  const fallbackEmpty = emptyText ?? t("seriesChart.empty");

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (sampledTimes.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const targetTime = ratio * xMax;
    let best = 0;
    let bestDelta = Number.POSITIVE_INFINITY;
    sampledTimes.forEach((time, index) => {
      const delta = Math.abs(time - targetTime);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = index;
      }
    });
    setHoverIndex(best);
  }

  const hoverTime =
    hoverIndex === null ? null : (sampledTimes[hoverIndex] ?? null);
  const hoverBand =
    hoverTime === null
      ? undefined
      : (bands.find(
          (band) => hoverTime >= band.startMs && hoverTime < band.endMs,
        ) ?? bands[bands.length - 1]);
  const hoverStageText =
    hoverBand && hoverTime !== null
      ? hoverBand.rampMs > 0 && hoverTime < hoverBand.startMs + hoverBand.rampMs
        ? t("seriesChart.stageRampActive", {
            index: hoverBand.index + 1,
            vus: targetAtBand(hoverBand, hoverTime),
            target: hoverBand.targetVus,
          })
        : t("seriesChart.stageHold", {
            index: hoverBand.index + 1,
            vus: hoverBand.targetVus,
          })
      : null;

  const formatTick = (value: number) =>
    unit === "%"
      ? formatChartValue(value, "%", locale)
      : formatNumber(value, locale);

  if (!hasData) {
    return (
      <div className="rounded border border-slate-200 bg-white p-2">
        <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
          <div className="flex flex-wrap gap-2">
            {series.map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1">
                <LegendSwatch item={item} />
                {item.label}
              </span>
            ))}
          </div>
          {unit ? <span>{unit}</span> : null}
        </div>
        <div
          className="flex items-center justify-center text-xs text-slate-400"
          style={{ height }}
        >
          {fallbackEmpty}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded border border-slate-200 bg-white p-2">
      <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-slate-400">
        <div className="flex flex-wrap gap-2">
          {series.map((item) => (
            <span key={item.label} className="inline-flex items-center gap-1">
              <LegendSwatch item={item} />
              {item.label}
            </span>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {pointCount > MAX_POINTS ? (
            <span>
              {t("seriesChart.sampled", { count: sampledTimes.length })}
            </span>
          ) : null}
          {unit ? <span>{unit}</span> : null}
        </div>
      </div>
      <div className="flex">
        <div className="relative w-10 shrink-0" style={{ height }}>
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
                {formatTick(value)}
              </span>
            );
          })}
        </div>
        <div
          data-testid="series-chart-plot"
          className="relative min-w-0 flex-1 touch-none"
          style={{ height }}
          role="img"
          aria-label={ariaLabel}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHoverIndex(null)}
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
                x={(band.startMs / xMax) * 100}
                y={0}
                width={((band.endMs - band.startMs) / xMax) * 100}
                height={100}
                fill={band.index % 2 === 0 ? "#f1f5f9" : "#e2e8f0"}
                opacity={0.65}
              />
            ))}
            {y.ticks.map((value) => (
              <line
                key={`y-${value}`}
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
                x1={(band.startMs / xMax) * 100}
                x2={(band.startMs / xMax) * 100}
                y1={0}
                y2={100}
                stroke="#cbd5e1"
                strokeWidth={0.5}
                strokeDasharray="2 2"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {series.map((item, seriesIndex) => {
              const points = sampledTimes
                .map((time, index) => {
                  const value = sampledValues[seriesIndex][index];
                  if (value === null) return null;
                  return `${((clamp(time, 0, xMax) / xMax) * 100).toFixed(2)},${(
                    100 -
                    (Math.min(value, y.max) / y.max) * 100
                  ).toFixed(2)}`;
                })
                .filter((point): point is string => point !== null);
              if (points.length === 0) return null;
              if (points.length === 1) {
                const [x, yValue] = points[0].split(",");
                return (
                  <circle
                    key={item.label}
                    cx={Number(x)}
                    cy={Number(yValue)}
                    r={1.2}
                    fill={item.color}
                  />
                );
              }
              return (
                <polyline
                  key={item.label}
                  points={points.join(" ")}
                  fill="none"
                  stroke={item.color}
                  strokeWidth={1.5}
                  strokeDasharray={item.dashed ? "4 2" : undefined}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
          {showStageLabels
            ? bands.map((band) => {
                const width = ((band.endMs - band.startMs) / xMax) * 100;
                if (width < 4) return null;
                const full = t("seriesChart.stageBand", {
                  index: band.index + 1,
                  vus: band.targetVus,
                });
                const short = t("seriesChart.stageBandShort", {
                  index: band.index + 1,
                });
                return (
                  <span
                    key={`stage-label-${band.index}`}
                    title={full}
                    className="pointer-events-none absolute top-0.5 truncate rounded bg-white/70 px-0.5 text-[9px] text-slate-500"
                    style={{
                      left: `${(band.startMs / xMax) * 100}%`,
                      width: `${width}%`,
                    }}
                  >
                    {width >= 12 ? full : short}
                  </span>
                );
              })
            : null}
          {hoverTime !== null ? (
            <>
              <span
                className="pointer-events-none absolute inset-y-0 w-px bg-slate-400"
                style={{ left: `${(hoverTime / xMax) * 100}%` }}
              />
              {series.map((item, seriesIndex) => {
                const value = sampledValues[seriesIndex][hoverIndex ?? 0];
                if (value === null || value === undefined) return null;
                return (
                  <span
                    key={`hover-dot-${item.label}`}
                    className="pointer-events-none absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white"
                    style={{
                      left: `${(hoverTime / xMax) * 100}%`,
                      top: `${100 - (Math.min(value, y.max) / y.max) * 100}%`,
                      backgroundColor: item.color,
                    }}
                  />
                );
              })}
              <div
                className="pointer-events-none absolute top-1 z-10 min-w-[120px] max-w-[220px] rounded border border-slate-200 bg-white/95 p-1.5 text-[10px] shadow-sm"
                style={{
                  left: `${(hoverTime / xMax) * 100}%`,
                  transform:
                    (hoverTime / xMax) * 100 > 50
                      ? "translateX(calc(-100% - 8px))"
                      : "translateX(8px)",
                }}
              >
                <div className="font-medium text-slate-600">
                  {formatShortDuration(hoverTime)}
                </div>
                {hoverStageText ? (
                  <div className="text-slate-400">{hoverStageText}</div>
                ) : null}
                {hoverBand &&
                hoverBand.rampMs > 0 &&
                hoverBand.fromVus !== hoverBand.targetVus ? (
                  <div className="text-slate-400">
                    {t("seriesChart.stageRampInfo", {
                      secs: Math.round(hoverBand.rampMs / 1000),
                      from: hoverBand.fromVus,
                      to: hoverBand.targetVus,
                    })}
                  </div>
                ) : null}
                <div className="mt-1 space-y-0.5">
                  {series.map((item, seriesIndex) => {
                    const value = sampledValues[seriesIndex][hoverIndex ?? 0];
                    return (
                      <div
                        key={`tooltip-${item.label}`}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <span
                            className="inline-block h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: item.color }}
                          />
                          {item.label}
                        </span>
                        <span className="font-medium text-slate-700">
                          {value === null || value === undefined
                            ? "-"
                            : formatChartValue(value, unit, locale)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
      <div className="mt-1 flex justify-between pl-10 text-[9px] text-slate-400">
        {xTicks.map((time) => (
          <span key={time}>{formatShortDuration(time)}</span>
        ))}
      </div>
      {showStageLabels && bands.length > 1 ? (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 pl-10 text-[9px] text-slate-400">
          {bands.map((band) => (
            <span key={`stage-legend-${band.index}`}>
              {t("seriesChart.stageBand", {
                index: band.index + 1,
                vus: band.targetVus,
              })}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
